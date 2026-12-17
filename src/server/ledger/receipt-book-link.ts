import { and, eq, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { parseReceiptPageNumber } from '@/lib/receipt-book-page';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, AuthzError, requireRole } from '@/server/auth/rbac';

const input = z.object({ entryId: z.string().min(1).max(64), page: z.string().max(20) });
const { journalEntries: entries, receiptBooks: books, receiptBookAssignments: assignments, receiptBookLinks: links } = tables;

export function canLinkReceiptPage(ctx: Ctx, entry: Pick<typeof entries.$inferSelect, 'createdBy' | 'type' | 'receiptBookId'>) {
  return ctx.writable && entry.receiptBookId === null
    && (entry.type === 'income' || entry.type === 'expense' || entry.type === 'goods_receipt')
    && (ctx.role === 'inst_admin' || ctx.role === 'cashier' || entry.createdBy === ctx.user.id);
}

export async function linkReceiptPage(ctx: Ctx, deps: TenantDbDeps, raw: unknown) {
  requireRole(ctx, 'collector');
  assertWritable(ctx);
  const parsed = input.safeParse(raw);
  if (!parsed.success) return 'invalid' as const;
  const page = parseReceiptPageNumber(parsed.data.page);
  if (page.kind !== 'page') return 'invalid' as const;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const entry = await tx.get(entries, parsed.data.entryId);
    if (!entry || entry.status !== 'posted' || !canLinkReceiptPage(ctx, entry)) throw new AuthzError('FORBIDDEN');
    const [existing] = await tx.select(links, eq(links.entryId, entry.id));
    if (existing) {
      if (existing.page !== page.page) return 'alreadyLinked' as const;
      const book = await tx.require(books, existing.bookId);
      return { page: existing.page, bookNumber: book.bookNumber };
    }
    const reversed = await tx.select(entries, and(eq(entries.reversesEntryId, entry.id), eq(entries.status, 'posted')));
    if (reversed.length) return 'ineligible' as const;

    const privileged = ctx.role === 'inst_admin' || ctx.role === 'cashier';
    const matches = await tx.select(assignments, and(
      eq(assignments.status, 'active'), lte(assignments.pageFrom, page.page), gte(assignments.pageTo, page.page),
      privileged ? undefined : eq(assignments.membershipId, ctx.membership.id),
    ));
    const [assignment] = matches;
    if (!assignment || matches.length !== 1) return 'outside' as const;
    const [book, holder, used, added] = await Promise.all([
      tx.get(books, assignment.bookId), tx.get(tables.memberships, assignment.membershipId),
      tx.select(entries, and(eq(entries.receiptBookId, assignment.bookId), eq(entries.slipNumber, page.canonical))),
      tx.select(links, and(eq(links.bookId, assignment.bookId), eq(links.page, page.page))),
    ]);
    if (book?.status !== 'assigned' || holder?.status !== 'active') return 'outside' as const;
    if (used.length || added.length) return 'used' as const;
    const link = await tx.insert(links, {
      id: ulid(), entryId: entry.id, bookId: book.id, assignmentId: assignment.id, page: page.page, linkedBy: ctx.user.id,
    });
    await audit(tx, ctx, { action: 'receipt_book.link', entityType: 'journal_entry', entityId: entry.id, after: link });
    return { page: page.page, bookNumber: book.bookNumber };
  });
}
