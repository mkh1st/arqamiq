import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import {
  parseReceiptPageNumber,
  type ActiveReceiptBookRanges,
  type ReceiptBookRangeMap,
} from '@/lib/receipt-book-page';
import { LedgerError } from './errors';
import type { JournalEntryRow } from './post';

export interface ResolvedReceiptBookPage {
  slipNumber: string | null;
  receiptBookId: string | null;
  receiptBookAssignmentId: string | null;
  bookNumber: string | null;
}

async function collectByIds<T>(ids: string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 400) {
    rows.push(...(await read(ids.slice(i, i + 400))));
  }
  return rows;
}

/**
 * Loads the effective posting member's active receipt book assignment ranges (`{ [bookNo]: [from, to] }`)
 * and all pages already consumed in those active assignments.
 * Scoped strictly to `ctx.tenant.id` and `ctx.membership.id` (target member during impersonation).
 */
export async function loadUserReceiptBookRanges(
  ctx: Ctx,
  deps: TenantDbDeps,
): Promise<ActiveReceiptBookRanges> {
  const db = createTenantDb(ctx, deps);
  const assignments = await db.select(
    tables.receiptBookAssignments,
    and(
      eq(tables.receiptBookAssignments.membershipId, ctx.membership.id),
      eq(tables.receiptBookAssignments.status, 'active'),
    ),
  );
  if (assignments.length === 0) {
    return { ranges: {}, usedPages: [] };
  }

  const bookIds = [...new Set(assignments.map((a) => a.bookId))];
  const books = await collectByIds(bookIds, (ids) =>
    db.select(
      tables.receiptBooks,
      and(inArray(tables.receiptBooks.id, ids), eq(tables.receiptBooks.status, 'assigned')),
    ),
  );
  const bookById = new Map(books.map((b) => [b.id, b]));

  const assignedPairs = assignments
    .map((a) => ({ assignment: a, book: bookById.get(a.bookId) }))
    .filter((pair): pair is { assignment: (typeof assignments)[number]; book: (typeof books)[number] } => Boolean(pair.book))
    .sort((a, b) => a.book.bookNumber.localeCompare(b.book.bookNumber));

  if (assignedPairs.length === 0) {
    return { ranges: {}, usedPages: [] };
  }

  const ranges: ReceiptBookRangeMap = {};
  const activeRangeByBookId = new Map<string, [number, number]>();
  for (const { assignment, book } of assignedPairs) {
    ranges[book.bookNumber] = [assignment.pageFrom, assignment.pageTo];
    activeRangeByBookId.set(book.id, [assignment.pageFrom, assignment.pageTo]);
  }

  const activeBookIds = [...activeRangeByBookId.keys()];
  const posted = await collectByIds(activeBookIds, (ids) =>
    db.select(
      tables.journalEntries,
      and(
        eq(tables.journalEntries.status, 'posted'),
        inArray(tables.journalEntries.receiptBookId, ids),
        sql`${tables.journalEntries.reversesEntryId} IS NULL`,
      ),
    ),
  );

  const usedSet = new Set<number>();
  const lateLinks = await collectByIds(activeBookIds, (ids) =>
    db.select(tables.receiptBookLinks, inArray(tables.receiptBookLinks.bookId, ids)),
  );
  for (const { bookId, page } of lateLinks) {
    const range = activeRangeByBookId.get(bookId);
    if (range && page >= range[0] && page <= range[1]) usedSet.add(page);
  }
  for (const entry of posted) {
    const range = entry.receiptBookId ? activeRangeByBookId.get(entry.receiptBookId) : undefined;
    if (!range || !entry.slipNumber) continue;
    const parsed = parseReceiptPageNumber(entry.slipNumber);
    if (parsed.kind === 'page' && parsed.page >= range[0] && parsed.page <= range[1]) {
      usedSet.add(parsed.page);
    }
  }

  return {
    ranges,
    usedPages: [...usedSet].sort((a, b) => a - b),
  };
}

/**
 * Authoritative server-side resolver for optional paper receipt page numbers on income, pledge payment,
 * and goods receipt posting. Runs inside the posting write transaction.
 */
export async function resolveReceiptBookPageTx(
  w: TenantWriter,
  ctx: Ctx,
  rawSlipNumber: string | null | undefined,
): Promise<ResolvedReceiptBookPage> {
  const parsed = parseReceiptPageNumber(rawSlipNumber);
  if (parsed.kind === 'empty') {
    return { slipNumber: null, receiptBookId: null, receiptBookAssignmentId: null, bookNumber: null };
  }
  if (parsed.kind === 'invalid') {
    throw new LedgerError('RECEIPT_PAGE_INVALID', { slipNumber: ['invalid'] });
  }

  const matches = await w.select(
    tables.receiptBookAssignments,
    and(
      eq(tables.receiptBookAssignments.membershipId, ctx.membership.id),
      eq(tables.receiptBookAssignments.status, 'active'),
      lte(tables.receiptBookAssignments.pageFrom, parsed.page),
      gte(tables.receiptBookAssignments.pageTo, parsed.page),
    ),
  );
  if (matches.length === 0) {
    throw new LedgerError('RECEIPT_PAGE_OUT_OF_RANGE', { slipNumber: ['outOfRange'] });
  }
  if (matches.length > 1) {
    throw new LedgerError('RECEIPT_BOOK_INVALID');
  }

  const assignment = matches[0]!;
  const book = await w.get(tables.receiptBooks, assignment.bookId);
  if (!book || book.status !== 'assigned') {
    throw new LedgerError('RECEIPT_PAGE_OUT_OF_RANGE', { slipNumber: ['outOfRange'] });
  }

  const existing = await w.select(
    tables.journalEntries,
    and(
      eq(tables.journalEntries.receiptBookId, book.id),
      eq(tables.journalEntries.slipNumber, parsed.canonical),
      sql`${tables.journalEntries.reversesEntryId} IS NULL`,
    ),
  );
  if (existing.length > 0) {
    throw new LedgerError('RECEIPT_PAGE_ALREADY_USED', { slipNumber: ['alreadyUsed'] });
  }
  const lateLinks = await w.select(tables.receiptBookLinks, and(
    eq(tables.receiptBookLinks.bookId, book.id), eq(tables.receiptBookLinks.page, parsed.page),
  ));
  if (lateLinks.length > 0) {
    throw new LedgerError('RECEIPT_PAGE_ALREADY_USED', { slipNumber: ['alreadyUsed'] });
  }

  return {
    slipNumber: parsed.canonical,
    receiptBookId: book.id,
    receiptBookAssignmentId: assignment.id,
    bookNumber: book.bookNumber,
  };
}

/**
 * Verifies whether an idempotent retry's `slipNumber` matches the already-posted entry's
 * `slipNumber`, `receiptBookId`, and `receiptBookAssignmentId`.
 */
export async function sameReceiptBookPageForReplay(
  w: TenantWriter,
  ctx: Ctx,
  existing: Pick<JournalEntryRow, 'slipNumber' | 'receiptBookId' | 'receiptBookAssignmentId'>,
  rawSlipNumber: string | null | undefined,
): Promise<boolean> {
  const parsed = parseReceiptPageNumber(rawSlipNumber);
  if (parsed.kind === 'invalid') return false;
  if (parsed.kind === 'empty') {
    return (
      existing.slipNumber === null &&
      existing.receiptBookId === null &&
      existing.receiptBookAssignmentId === null
    );
  }

  if (
    existing.slipNumber !== parsed.canonical ||
    !existing.receiptBookId ||
    !existing.receiptBookAssignmentId
  ) {
    return false;
  }

  const assignment = await w.get(tables.receiptBookAssignments, existing.receiptBookAssignmentId);
  return Boolean(
    assignment &&
      assignment.bookId === existing.receiptBookId &&
      assignment.membershipId === ctx.membership.id &&
      parsed.page >= assignment.pageFrom &&
      parsed.page <= assignment.pageTo,
  );
}
