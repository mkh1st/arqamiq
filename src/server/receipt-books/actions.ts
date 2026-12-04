'use server';

import { revalidatePath } from 'next/cache';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireRole } from '@/server/auth/rbac';
import { assignReceiptBook, returnReceiptBook } from './service';

export async function updateReceiptBookAction(slug: string, form: FormData) {
  const ctx = await getCtx(slug);
  requireRole(ctx, 'inst_admin');
  assertWritable(ctx);
  const deps = getAuth();
  const result = form.get('action') === 'return'
    ? await returnReceiptBook(ctx, deps, form.get('id'))
    : await assignReceiptBook(ctx, deps, {
      membershipId: form.get('membershipId'), bookNumber: form.get('bookNumber'),
      pageFrom: form.get('pageFrom'), pageTo: form.get('pageTo'),
    });
  revalidatePath(`/${await getLocale()}/t/${ctx.tenant.slug}/receipt-books`);
  return result;
}
