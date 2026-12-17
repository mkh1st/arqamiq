'use server';

import { revalidatePath } from 'next/cache';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, AuthzError, requireCan } from '@/server/auth/rbac';
import { linkReceiptPage } from '@/server/ledger/receipt-book-link';
import { assignBook, completeBook, createBook, returnBook } from './service';

export async function linkReceiptPageAction(slug: string, entryId: string, form: FormData) {
  const ctx = await getCtx(slug);
  try {
    const result = await linkReceiptPage(ctx, getAuth(), { entryId, page: form.get('page') });
    if (typeof result === 'object') {
      const prefix = `/${await getLocale()}/t/${ctx.tenant.slug}`;
      revalidatePath(`${prefix}/transactions`);
      revalidatePath(`${prefix}/receipt-books`);
      revalidatePath('/[locale]/(app)/t/[slug]/cash-receipt-book-ledger/[bookId]', 'page');
      revalidatePath('/[locale]/(app)/t/[slug]/receipts/[id]', 'page');
      revalidatePath('/[locale]/(app)/t/[slug]/donors/[id]', 'page');
    }
    return result;
  } catch (error) {
    if (error instanceof AuthzError) return 'forbidden' as const;
    console.error('Receipt book link failed', { tenantId: ctx.tenant.id, userId: ctx.user.id });
    return 'failed' as const;
  }
}

export async function updateReceiptBookAction(slug: string, form: FormData) {
  const ctx = await getCtx(slug);
  try {
    requireCan(ctx, 'receipt_book.manage');
    assertWritable(ctx);
    const deps = getAuth();
    let result;
    switch (form.get('action')) {
      case 'create':
        result = await createBook(ctx, deps, {
          bookNumber: form.get('bookNumber'), pageFrom: form.get('pageFrom'), pageTo: form.get('pageTo'),
        });
        break;
      case 'assign':
        result = await assignBook(ctx, deps, { bookId: form.get('bookId'), membershipId: form.get('membershipId') });
        break;
      case 'complete':
        result = await completeBook(ctx, deps, form.get('bookId'));
        break;
      case 'return':
        result = await returnBook(ctx, deps, {
          assignmentId: form.get('assignmentId'), lastUsedPage: form.get('lastUsedPage'), unused: form.get('unused') === 'on', note: form.get('note'),
          verification: form.get('verification'),
        });
        break;
      default:
        return 'invalid' as const;
    }
    if (result === 'created' || result === 'assigned' || result === 'returned' || result === 'completed' || result === 'verificationChanged') {
      revalidatePath(`/${await getLocale()}/t/${ctx.tenant.slug}/receipt-books`);
      revalidatePath('/[locale]/(app)/t/[slug]/cash-receipt-book-ledger/[bookId]', 'page');
    }
    return result;
  } catch (error) {
    if (error instanceof AuthzError) return 'forbidden' as const;
    console.error('Receipt book update failed', { tenantId: ctx.tenant.id, userId: ctx.user.id });
    return 'failed' as const;
  }
}
