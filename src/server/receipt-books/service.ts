import { createHash } from 'node:crypto';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantReader } from '@/db/repo';
import { normalizeDigits } from '@/lib/money';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, requireCan, requireRole } from '@/server/auth/rbac';

const books = tables.receiptBooks;
const assignments = tables.receiptBookAssignments;
const entries = tables.journalEntries;
const links = tables.receiptBookLinks;
const id = z.string().min(1).max(64);
const page = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  const digits = normalizeDigits(value).trim();
  return /^\d+$/.test(digits) ? Number(digits) : value;
}, z.number().int().min(1).max(999999));
const bookInput = z.object({
  bookNumber: z.string().transform((value) => value.normalize('NFKC').trim().toUpperCase()).pipe(z.string().min(1).max(60)),
  pageFrom: page,
  pageTo: page,
}).refine(({ pageFrom, pageTo }) => pageTo >= pageFrom);
const assignmentInput = z.object({ bookId: id, membershipId: id });
const returnInput = z.object({
  assignmentId: id,
  lastUsedPage: z.preprocess((value) => value || null, page.nullable()),
  unused: z.boolean().default(false),
  note: z.string().trim().max(1000).nullable().optional(),
  verification: z.string().regex(/^[a-f\d]{64}$/),
}).refine(({ unused, lastUsedPage }) => unused === (lastUsedPage === null));
type Assignment = typeof assignments.$inferSelect;

// Keep queries below SQLite's bind limit even for institutions with many books or pages.
async function collectByIds<T>(ids: string[], read: (ids: string[]) => Promise<T[]>) {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 400) rows.push(...await read(ids.slice(i, i + 400)));
  return rows;
}

async function recordedEntries(db: TenantReader, assignmentIds: string[]) {
  const [original, late] = await Promise.all([
    collectByIds(assignmentIds, (ids) => db.select(entries, and(
      eq(entries.status, 'posted'), inArray(entries.receiptBookAssignmentId, ids),
      sql`${entries.reversesEntryId} IS NULL`,
    ))),
    collectByIds(assignmentIds, (ids) => db.select(links, inArray(links.assignmentId, ids))),
  ]);
  const linkByEntry = new Map(late.map((row) => [row.entryId, row]));
  const linkedEntries = await collectByIds([...linkByEntry.keys()], (ids) => db.select(entries, inArray(entries.id, ids)));
  return [...original, ...linkedEntries.map((entry) => {
    const link = linkByEntry.get(entry.id)!;
    return { ...entry, receiptBookAssignmentId: link.assignmentId, slipNumber: String(link.page) };
  })];
}

function verificationToken(summary: { amount: number | null; pages: number[] }) {
  return createHash('sha256').update(JSON.stringify([summary.amount, summary.pages])).digest('hex');
}

async function summarize(db: TenantReader, rows: Assignment[], receiptViewerId?: string) {
  const stats = new Map(rows.map((row) => [row.id, {
    amount: 0 as number | null, pages: [] as number[],
    transactions: [] as { id: string; receiptId: string | null; page: number; amount: number; type: typeof entries.$inferSelect.type; reversed: boolean }[],
  }]));
  const posted = await recordedEntries(db, rows.map(({ id }) => id));
  if (!posted.length) return stats;
  const entryIds = posted.map(({ id }) => id);
  const [methods, reversals, receipts] = await Promise.all([
    db.select(tables.paymentMethods, eq(tables.paymentMethods.type, 'cash')),
    collectByIds(entryIds, (ids) => db.select(entries, and(eq(entries.status, 'posted'), inArray(entries.reversesEntryId, ids)))),
    collectByIds(entryIds, (ids) => db.select(tables.receipts, inArray(tables.receipts.entryId, ids))),
  ]);
  const cashMethods = new Set(methods.map(({ id }) => id));
  const receiptIds = new Map(receipts.map(({ id, entryId }) => [entryId, id]));
  const reversed = new Set(reversals.map(({ reversesEntryId }) => reversesEntryId));
  for (const entry of posted) {
    const summary = stats.get(entry.receiptBookAssignmentId ?? '');
    if (!summary) continue;
    const page = Number(entry.slipNumber);
    summary.pages.push(page);
    const isReversed = reversed.has(entry.id);
    if (receiptViewerId === undefined || receiptViewerId === entry.createdBy) {
      summary.transactions.push({ id: entry.id, receiptId: receiptIds.get(entry.id) ?? null, page, amount: entry.amount, type: entry.type, reversed: isReversed });
    }
    if (summary.amount !== null && entry.type === 'income' && entry.paymentMethodId && cashMethods.has(entry.paymentMethodId) && !reversed.has(entry.id)) {
      const amount = summary.amount + entry.amount;
      summary.amount = Number.isSafeInteger(amount) ? amount : null;
    }
  }
  for (const summary of stats.values()) {
    summary.pages.sort((a, b) => a - b);
    summary.transactions.sort((a, b) => a.page - b.page);
  }
  return stats;
}

export async function createBook(ctx: Ctx, deps: TenantDbDeps, raw: unknown) {
  requireCan(ctx, 'receipt_book.manage');
  assertWritable(ctx);
  const result = bookInput.safeParse(raw);
  if (!result.success) return 'invalid' as const;
  const spec = result.data;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const duplicate = await tx.select(books, eq(books.bookNumber, spec.bookNumber));
    if (duplicate.length) return 'duplicate' as const;
    const conflicts = await tx.select(books, and(lte(books.pageFrom, spec.pageTo), gte(books.pageTo, spec.pageFrom)));
    if (conflicts.length) return 'overlap' as const;
    const book = await tx.insert(books, { ...spec, id: ulid(), createdBy: ctx.user.id });
    await audit(tx, ctx, { action: 'receipt_book.create', entityType: 'receipt_book', entityId: book.id, after: book });
    return 'created' as const;
  });
}

export async function assignBook(ctx: Ctx, deps: TenantDbDeps, raw: unknown) {
  requireCan(ctx, 'receipt_book.manage');
  assertWritable(ctx);
  const result = assignmentInput.safeParse(raw);
  if (!result.success) return 'invalid' as const;
  const { bookId, membershipId } = result.data;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const book = await tx.get(books, bookId);
    if (book?.status !== 'available') return 'bookUnavailable' as const;
    const member = await tx.get(tables.memberships, membershipId);
    if (member?.status !== 'active') return 'memberUnavailable' as const;
    const history = await tx.select(assignments, eq(assignments.bookId, book.id));
    const pageFrom = history.reduce((next, row) => Math.max(next, (row.lastUsedPage ?? 0) + 1), book.pageFrom);
    const active = await tx.select(assignments, and(
      eq(assignments.membershipId, member.id), eq(assignments.status, 'active'),
      lte(assignments.pageFrom, book.pageTo), gte(assignments.pageTo, pageFrom),
    ));
    if (active.length) return 'overlap' as const;
    const row = await tx.insert(assignments, {
      id: ulid(), bookId, membershipId, pageFrom, pageTo: book.pageTo, assignedAt: new Date(), assignedBy: ctx.user.id,
    });
    await tx.update(books, book.id, { status: 'assigned', updatedAt: new Date() });
    await audit(tx, ctx, { action: 'receipt_book.assign', entityType: 'receipt_book', entityId: book.id, after: row });
    return 'assigned' as const;
  });
}

export async function returnBook(ctx: Ctx, deps: TenantDbDeps, raw: unknown) {
  requireCan(ctx, 'receipt_book.manage');
  assertWritable(ctx);
  const result = returnInput.safeParse(raw);
  if (!result.success) return 'invalid' as const;
  const { assignmentId, lastUsedPage, note, verification } = result.data;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const assignment = await tx.get(assignments, assignmentId);
    if (!assignment) return 'invalid' as const;
    if (assignment.status === 'returned') {
      return assignment.lastUsedPage === lastUsedPage && assignment.returnNote === (note || null)
        ? 'returned' as const : 'assignmentReturned' as const;
    }
    const book = await tx.require(books, assignment.bookId);
    const summary = (await summarize(tx, [assignment])).get(assignment.id)!;
    if (verification !== verificationToken(summary)) return 'verificationChanged' as const;
    if (summary.amount === null) return 'amountTooLarge' as const;
    const total = book.totalCollectedAmount + summary.amount;
    if (!Number.isSafeInteger(total)) return 'amountTooLarge' as const;
    const highest = summary.pages.at(-1) ?? assignment.pageFrom;
    // A null last page means the whole assignment came back untouched.
    if (lastUsedPage === null ? summary.pages.length > 0 : lastUsedPage < highest || lastUsedPage > assignment.pageTo) return 'pageOutside' as const;
    const now = new Date();
    const after = await tx.update(assignments, assignment.id, {
      status: 'returned', amountCollected: summary.amount, lastUsedPage, returnNote: note || null,
      returnedBy: ctx.user.id, returnedAt: now,
    });
    await tx.update(books, book.id, {
      status: lastUsedPage === book.pageTo ? 'completed' : 'available',
      totalCollectedAmount: total, updatedAt: now,
    });
    await audit(tx, ctx, { action: 'receipt_book.return', entityType: 'receipt_book', entityId: book.id, before: assignment, after });
    return 'returned' as const;
  });
}

export async function completeBook(ctx: Ctx, deps: TenantDbDeps, raw: unknown) {
  requireCan(ctx, 'receipt_book.manage');
  assertWritable(ctx);
  const parsed = id.safeParse(raw);
  if (!parsed.success) return 'invalid' as const;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const book = await tx.get(books, parsed.data);
    if (book?.status === 'completed') return 'completed' as const;
    if (book?.status !== 'available') return 'bookUnavailable' as const;
    const after = await tx.update(books, book.id, { status: 'completed', updatedAt: new Date() });
    await audit(tx, ctx, { action: 'receipt_book.complete', entityType: 'receipt_book', entityId: book.id, before: book, after });
    return 'completed' as const;
  });
}

export async function readRegister(ctx: Ctx, deps: TenantDbDeps, bookId?: string) {
  requireRole(ctx, 'collector');
  const viewAll = can(ctx, 'receipt_book.view_all');
  const db = createTenantDb(ctx, deps);
  const rows = await db.select(assignments, and(
    bookId === undefined ? undefined : eq(assignments.bookId, bookId),
    viewAll ? undefined : eq(assignments.membershipId, ctx.membership.id),
    viewAll || bookId !== undefined ? undefined : eq(assignments.status, 'active'),
  ));
  const bookIds = [...new Set(rows.map((row) => row.bookId))];
  const [visibleBooks, allMembers, summaries] = await Promise.all([
    viewAll ? db.select(books, bookId === undefined ? undefined : eq(books.id, bookId))
      : collectByIds(bookIds, (ids) => db.select(books, inArray(books.id, ids))),
    viewAll || bookId !== undefined ? db.listTenantMembers() : [],
    summarize(db, rows, can(ctx, 'report.all') ? undefined : ctx.user.id),
  ]);
  const members = !viewAll && bookId !== undefined
    ? (() => {
        const referenced = new Set(rows.flatMap((row) => [
          row.membershipId,
          row.assignedBy,
          ...(row.returnedBy ? [row.returnedBy] : []),
        ]));
        return allMembers
          .filter((m) => referenced.has(m.membershipId) || referenced.has(m.userId))
          .map((m) => ({ ...m, mobile: null, email: null }));
      })()
    : allMembers;
  return {
    viewAll, members,
    books: visibleBooks.sort((a, b) => a.bookNumber.localeCompare(b.bookNumber)).map((book) => ({
      ...book,
      assignments: rows.filter(({ bookId }) => bookId === book.id)
        .sort((a, b) => a.pageFrom - b.pageFrom || a.assignedAt.getTime() - b.assignedAt.getTime())
        .map((row) => {
          const summary = summaries.get(row.id);
          return { ...row, summary, verification: summary && verificationToken(summary) };
        }),
    })),
  };
}
