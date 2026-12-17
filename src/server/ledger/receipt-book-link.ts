import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { parseReceiptPageNumber } from '@/lib/receipt-book-page';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, AuthzError, requireRole } from '@/server/auth/rbac';

const input = z.object({ entryId: z.string().min(1).max(64), page: z.string().max(20) });
const { journalEntries: entries, receiptBooks: books, receiptBookAssignments: assignments, receiptBookLinks: links } = tables;

function mapLinkDbError(err: unknown): 'used' | 'alreadyLinked' | 'outside' | null {
  const stack: unknown[] = [err];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const rec = cur as { message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof rec.message === 'string') {
      const m = rec.message;
      if (m.includes('rbl_page_uq') || m.includes('LEDGER:RECEIPT_PAGE_ALREADY_USED')) return 'used';
      if (m.includes('rbl_entry_uq') || m.includes('receipt_book_links.entry_id')) return 'alreadyLinked';
      if (m.includes('LEDGER:RECEIPT_BOOK_INVALID')) return 'outside';
    }
    if (rec.cause !== undefined) stack.push(rec.cause);
    if (Array.isArray(rec.errors)) for (const nested of rec.errors) stack.push(nested);
  }
  return null;
}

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
  try {
    return await createTenantDb(ctx, deps, { ledgerWriter: true }).write(async (tx) => {
      const entry = await tx.get(entries, parsed.data.entryId);
      const privileged = ctx.role === 'inst_admin' || ctx.role === 'cashier';
      if (!entry || !(privileged || entry.createdBy === ctx.user.id)) throw new AuthzError('FORBIDDEN');
      if (entry.receiptBookId !== null) return 'alreadyLinked' as const;
      if (entry.status !== 'posted' || !(entry.type === 'income' || entry.type === 'expense' || entry.type === 'goods_receipt')) {
        return 'ineligible' as const;
      }
      const [existing] = await tx.select(links, eq(links.entryId, entry.id));
      if (existing) {
        if (existing.page !== page.page) return 'alreadyLinked' as const;
        const book = await tx.require(books, existing.bookId);
        return { page: existing.page, bookNumber: book.bookNumber };
      }
      const reversed = await tx.select(entries, and(eq(entries.reversesEntryId, entry.id), eq(entries.status, 'posted')));
      if (reversed.length) return 'ineligible' as const;

      const matches = await tx.select(assignments, and(
        eq(assignments.status, 'active'), lte(assignments.pageFrom, page.page), gte(assignments.pageTo, page.page),
        privileged ? undefined : eq(assignments.membershipId, ctx.membership.id),
      ));
      const [assignment] = matches;
      if (!assignment || matches.length !== 1) return 'outside' as const;
      const [book, holder, used, added] = await Promise.all([
        tx.get(books, assignment.bookId), tx.get(tables.memberships, assignment.membershipId),
        tx.select(entries, and(
          eq(entries.receiptBookId, assignment.bookId),
          eq(entries.slipNumber, page.canonical),
          sql`${entries.reversesEntryId} IS NULL`,
        )),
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
  } catch (error) {
    if (error instanceof AuthzError) throw error;
    const mapped = mapLinkDbError(error);
    if (mapped) return mapped;
    throw error;
  }
}
