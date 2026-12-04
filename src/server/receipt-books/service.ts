import { and, eq, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, requireRole } from '@/server/auth/rbac';

const assignment = z.object({
  membershipId: z.string().min(1).max(64),
  bookNumber: z.string().trim().min(1).max(60).transform((value) => value.normalize('NFKC').toUpperCase()),
  pageFrom: z.coerce.number().int().min(1).max(999999),
  pageTo: z.coerce.number().int().min(1).max(999999),
}).refine((value) => value.pageTo >= value.pageFrom);

export async function assignReceiptBook(ctx: Ctx, deps: TenantDbDeps, raw: unknown) {
  requireRole(ctx, 'inst_admin');
  assertWritable(ctx);
  const result = assignment.safeParse(raw);
  if (!result.success) return 'invalid' as const;
  const spec = result.data;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const member = await tx.get(tables.memberships, spec.membershipId);
    if (member?.status !== 'active') return 'memberUnavailable' as const;
    const conflicts = await tx.select(tables.receiptBooks, and(
      eq(tables.receiptBooks.bookNumber, spec.bookNumber),
      lte(tables.receiptBooks.pageFrom, spec.pageTo),
      gte(tables.receiptBooks.pageTo, spec.pageFrom),
    ));
    if (conflicts.length) return 'overlap' as const;
    const book = await tx.insert(tables.receiptBooks, {
      ...spec, id: ulid(), assignedBy: ctx.user.id,
    });
    await audit(tx, ctx, { action: 'receipt_book.assign', entityType: 'receipt_book', entityId: book.id, after: book });
    return 'assigned' as const;
  });
}

export async function returnReceiptBook(ctx: Ctx, deps: TenantDbDeps, id: unknown) {
  requireRole(ctx, 'inst_admin');
  assertWritable(ctx);
  if (typeof id !== 'string' || !id || id.length > 64) return 'invalid' as const;
  return createTenantDb(ctx, deps).write(async (tx) => {
    const book = await tx.get(tables.receiptBooks, id);
    if (!book) return 'invalid' as const;
    if (book.status === 'done') return 'returned' as const;
    const after = await tx.update(tables.receiptBooks, id, { status: 'done', returnedAt: new Date() });
    await audit(tx, ctx, { action: 'receipt_book.return', entityType: 'receipt_book', entityId: id, before: book, after });
    return 'returned' as const;
  });
}
