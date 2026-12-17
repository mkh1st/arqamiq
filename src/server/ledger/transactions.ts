import { and, desc, eq, gte, inArray, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import * as schema from '@/db/schema';
import { normalizeBdMobile } from '@/lib/mobile';
import { normalizeDigits } from '@/lib/money';
import { AuthzError, can, hasCapability } from '@/server/auth/rbac';
import type { ActionResult } from './errors';
import { canLinkReceiptPage } from './receipt-book-link';
import { transactionsFilterSchema, type TransactionCursor } from './schemas';

export interface TransactionItemDto {
  id: string;
  type: (typeof schema.ENTRY_TYPES)[number];
  entryDate: string;
  createdAtMs: number;
  amount: number;
  isInKind: boolean;
  memo: string | null;
  payerName: string | null;
  reversesEntryId: string | null;
  reversalReason: string | null;
  fundId: string | null;
  fundName: string | null;
  fundNameBn: string | null;
  headId: string | null;
  headName: string | null;
  headNameBn: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  paymentMethodLabel: string | null;
  donorName: string | null;
  donorNameBn: string | null;
  creatorName: string;
  receiptId: string | null;
  receiptNo: string | null;
  slipNumber: string | null;
  receiptBookNumber: string | null;
  attachments: { id: string; mime: string }[];
  isReversed: boolean;
  canReverse: boolean;
  canLinkReceiptPage?: boolean;
}

export interface TransactionsPageDto {
  items: TransactionItemDto[];
  hasMore: boolean;
  nextCursor: TransactionCursor | null;
}

export interface TransactionFilterOptions {
  funds: { id: string; code: string; name: string; nameBn: string | null }[];
  heads: { id: string; kind: 'income' | 'expense'; code: string; name: string; nameBn: string | null }[];
  canReverseAny: boolean;
  isCollector: boolean;
}

/**
 * Cursor-paginated transactions list ordered newest first (`entry_date DESC, created_at DESC, id DESC`).
 * Permission filter runs INSIDE SQL `WHERE`: collectors only ever read their own entries.
 */
export async function listTransactions(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawFilter: unknown,
  now: Date = new Date(),
): Promise<ActionResult<TransactionsPageDto>> {
  const parsed = transactionsFilterSchema.safeParse(rawFilter ?? {});
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }

  if (!can(ctx, 'report.all') && !can(ctx, 'report.own')) {
    throw new AuthzError('FORBIDDEN');
  }

  const f = parsed.data;
  const conditions: SQL[] = [
    eq(schema.journalEntries.tenantId, ctx.tenant.id),
    eq(schema.journalEntries.status, 'posted'),
  ];

  // Report-own RBAC enforced at query layer (P4-S04 / P13-S16 security rule)
  if (!can(ctx, 'report.all')) {
    conditions.push(eq(schema.journalEntries.createdBy, ctx.user.id));
  }

  if (f.fundId) conditions.push(eq(schema.journalEntries.fundId, f.fundId));
  if (f.headId) conditions.push(eq(schema.journalEntries.headId, f.headId));
  if (f.type !== 'all') conditions.push(eq(schema.journalEntries.type, f.type));
  if (f.dateFrom) conditions.push(gte(schema.journalEntries.entryDate, f.dateFrom));
  if (f.dateTo) conditions.push(lte(schema.journalEntries.entryDate, f.dateTo));
  if (f.search) {
    const query = f.search;
    const digits = normalizeDigits(query);
    const phone = normalizeBdMobile(query) ?? digits;
    const { donors, journalEntries, receiptBooks, receiptBookLinks, receipts } = schema;
    conditions.push(sql`(
      instr(lower(${journalEntries.payerName}), lower(${query})) > 0
      OR instr(lower(${journalEntries.slipNumber}), lower(${query})) > 0
      OR instr(lower(${journalEntries.slipNumber}), lower(${digits})) > 0
      OR EXISTS (
        SELECT 1 FROM ${receiptBookLinks} l JOIN ${receiptBooks} b ON b.id = l.book_id AND b.tenant_id = l.tenant_id
        WHERE l.tenant_id = ${journalEntries.tenantId} AND l.entry_id = ${journalEntries.id}
          AND (instr(CAST(l.page AS TEXT), ${digits}) > 0 OR instr(lower(b.book_no), lower(${query})) > 0
            OR instr(lower(b.book_no), lower(${digits})) > 0)
      )
      OR EXISTS (
        SELECT 1 FROM ${receiptBooks}
        WHERE ${receiptBooks.tenantId} = ${journalEntries.tenantId} AND ${receiptBooks.id} = ${journalEntries.receiptBookId}
          AND (instr(lower(${receiptBooks.bookNumber}), lower(${query})) > 0
            OR instr(lower(${receiptBooks.bookNumber}), lower(${digits})) > 0)
      )
      OR EXISTS (
        SELECT 1 FROM ${donors}
        WHERE ${donors.tenantId} = ${journalEntries.tenantId} AND ${donors.id} = ${journalEntries.donorId}
          AND (instr(lower(${donors.name}), lower(${query})) > 0
            OR instr(lower(${donors.nameBn}), lower(${query})) > 0
            OR instr(${donors.mobile}, ${phone}) > 0)
      )
      OR EXISTS (
        SELECT 1 FROM ${receipts}
        WHERE ${receipts.tenantId} = ${journalEntries.tenantId} AND ${receipts.entryId} = ${journalEntries.id}
          AND instr(lower(${receipts.receiptNo}), lower(${digits})) > 0
      )
    )`);
  }

  if (f.cursor) {
    const cursorDate = new Date(f.cursor.createdAtMs);
    const keyset = or(
      lt(schema.journalEntries.entryDate, f.cursor.entryDate),
      and(
        eq(schema.journalEntries.entryDate, f.cursor.entryDate),
        lt(schema.journalEntries.createdAt, cursorDate),
      ),
      and(
        eq(schema.journalEntries.entryDate, f.cursor.entryDate),
        eq(schema.journalEntries.createdAt, cursorDate),
        lt(schema.journalEntries.id, f.cursor.id),
      ),
    );
    if (keyset) conditions.push(keyset);
  }

  const pageRows = await deps.db
    .select()
    .from(schema.journalEntries)
    .where(and(...conditions))
    .orderBy(desc(schema.journalEntries.entryDate), desc(schema.journalEntries.createdAt), desc(schema.journalEntries.id))
    .limit(f.limit + 1);

  const hasMore = pageRows.length > f.limit;
  const slice = hasMore ? pageRows.slice(0, f.limit) : pageRows;

  if (slice.length === 0) {
    return { ok: true, data: { items: [], hasMore: false, nextCursor: null } };
  }

  const entryIds = slice.map((r) => r.id);
  const tdb = createTenantDb(ctx, deps);
  const links = await tdb.select(tables.receiptBookLinks, inArray(tables.receiptBookLinks.entryId, entryIds));
  const linkByEntry = new Map(links.map((link) => [link.entryId, link]));

  const [funds, heads, subtypes, pms, receipts, reversals, users, donors, attachments, books] = await Promise.all([
    tdb.select(tables.funds),
    tdb.select(tables.heads),
    tdb.select(tables.headSubtypes),
    tdb.select(tables.paymentMethods),
    deps.db
      .select({ id: schema.receipts.id, entryId: schema.receipts.entryId, receiptNo: schema.receipts.receiptNo, voidedByEntryId: schema.receipts.voidedByEntryId })
      .from(schema.receipts)
      .where(and(eq(schema.receipts.tenantId, ctx.tenant.id), inArray(schema.receipts.entryId, entryIds))),
    deps.db
      .select({ reversesEntryId: schema.journalEntries.reversesEntryId })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.tenantId, ctx.tenant.id), inArray(schema.journalEntries.reversesEntryId, entryIds))),
    (() => {
      const userIds = Array.from(new Set(slice.map((r) => r.createdBy)));
      return deps.db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, userIds));
    })(),
    (() => {
      const donorIds = Array.from(new Set(slice.map((r) => r.donorId).filter((v): v is string => !!v)));
      return donorIds.length > 0
        ? deps.db
            .select({ id: schema.donors.id, name: schema.donors.name, nameBn: schema.donors.nameBn })
            .from(schema.donors)
            .where(and(eq(schema.donors.tenantId, ctx.tenant.id), inArray(schema.donors.id, donorIds)))
        : Promise.resolve([]);
    })(),
    tdb.select(tables.attachments, and(
      eq(tables.attachments.entityType, 'journal_entry'),
      inArray(tables.attachments.entityId, entryIds),
    )),
    (() => {
      const bookIds = [...new Set([...links.map((link) => link.bookId), ...slice.flatMap((r) => r.receiptBookId ? [r.receiptBookId] : [])])];
      return bookIds.length > 0
        ? tdb.select(tables.receiptBooks, inArray(tables.receiptBooks.id, bookIds))
        : Promise.resolve([]);
    })(),
  ]);

  const fundMap = new Map(funds.map((x) => [x.id, x]));
  const headMap = new Map(heads.map((x) => [x.id, x]));
  const subtypeMap = new Map(subtypes.map((x) => [x.id, x]));
  const pmMap = new Map(pms.map((x) => [x.id, x]));
  const receiptMap = new Map(receipts.map((x) => [x.entryId, x]));
  const reversedSet = new Set(reversals.map((r) => r.reversesEntryId).filter((v): v is string => !!v));
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const donorMap = new Map(donors.map((d) => [d.id, d]));
  const bookMap = new Map(books.map((b) => [b.id, b.bookNumber]));
  const attachmentsByEntry = new Map<string, TransactionItemDto['attachments']>();
  for (const { id, mime, entityId } of attachments) {
    const current = attachmentsByEntry.get(entityId) ?? [];
    current.push({ id, mime });
    attachmentsByEntry.set(entityId, current);
  }

  const items: TransactionItemDto[] = slice.map((r) => {
    const fund = r.fundId ? fundMap.get(r.fundId) : undefined;
    const head = r.headId ? headMap.get(r.headId) : undefined;
    const sub = r.subtypeId ? subtypeMap.get(r.subtypeId) : undefined;
    const pm = r.paymentMethodId ? pmMap.get(r.paymentMethodId) : undefined;
    const rcpt = receiptMap.get(r.id);
    const link = linkByEntry.get(r.id);
    const bookId = link?.bookId ?? r.receiptBookId;
    const isReversed = reversedSet.has(r.id) || (rcpt ? rcpt.voidedByEntryId !== null : false);
    const reversibleType = r.type !== 'reversal' && r.type !== 'transfer';
    const canReverse =
      ctx.writable &&
      reversibleType &&
      !isReversed &&
      can(ctx, 'entry.reverse', { createdBy: r.createdBy, postedAt: r.postedAt ?? undefined }, now);

    return {
      id: r.id,
      type: r.type,
      entryDate: r.entryDate,
      createdAtMs: r.createdAt.getTime(),
      amount: r.amount,
      isInKind: r.isInKind,
      memo: r.memo,
      payerName: r.payerName,
      reversesEntryId: r.reversesEntryId,
      reversalReason: r.reversalReason,
      fundId: r.fundId,
      fundName: fund?.name ?? null,
      fundNameBn: fund?.nameBn ?? null,
      headId: r.headId,
      headName: head?.name ?? null,
      headNameBn: head?.nameBn ?? null,
      subtypeName: sub?.name ?? null,
      subtypeNameBn: sub?.nameBn ?? null,
      paymentMethodLabel: pm?.label ?? null,
      donorName: r.donorId ? donorMap.get(r.donorId)?.name ?? null : null,
      donorNameBn: r.donorId ? donorMap.get(r.donorId)?.nameBn ?? null : null,
      creatorName: userMap.get(r.createdBy) ?? '',
      receiptId: rcpt?.id ?? null,
      receiptNo: rcpt?.receiptNo ?? null,
      slipNumber: link ? String(link.page) : r.slipNumber,
      receiptBookNumber: bookId ? bookMap.get(bookId) ?? null : null,
      attachments: attachmentsByEntry.get(r.id) ?? [],
      isReversed,
      canReverse,
      canLinkReceiptPage: !link && !isReversed && canLinkReceiptPage(ctx, r),
    };
  });

  const last = items[items.length - 1]!;
  const nextCursor: TransactionCursor | null = hasMore
    ? { entryDate: last.entryDate, createdAtMs: last.createdAtMs, id: last.id }
    : null;

  return { ok: true, data: { items, hasMore, nextCursor } };
}

/** Loads filter options for `/t/[slug]/transactions` (scoped to assigned income heads for collectors). */
export async function getTransactionFilterOptions(ctx: Ctx, deps: TenantDbDeps): Promise<TransactionFilterOptions> {
  const tdb = createTenantDb(ctx, deps);
  const isCollector = !can(ctx, 'report.all');
  const [rawFunds, rawHeads, rawScopes] = await Promise.all([
    tdb.select(tables.funds),
    tdb.select(tables.heads),
    isCollector ? tdb.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id)) : Promise.resolve([]),
  ]);

  const scopeIds = isCollector ? new Set(rawScopes.map((s) => s.headId)) : null;

  const funds = rawFunds
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => ({ id: f.id, code: f.code, name: f.name, nameBn: f.nameBn }));

  const heads = rawHeads
    .filter((h) => !h.isSystem)
    .filter((h) => !scopeIds || (h.kind === 'income' && scopeIds.has(h.id)))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((h) => ({ id: h.id, kind: h.kind, code: h.code, name: h.name, nameBn: h.nameBn }));

  return {
    funds,
    heads,
    canReverseAny: ctx.writable && hasCapability(ctx, 'entry.reverse'),
    isCollector,
  };
}
