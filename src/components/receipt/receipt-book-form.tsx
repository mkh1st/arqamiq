'use client';

import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchablePicker } from '@/components/ui/searchable-picker';
import { updateReceiptBookAction } from '@/server/receipt-books/actions';

export function ReceiptBookForm({ slug, members, returnId }: {
  slug: string;
  members?: { membershipId: string; name: string; mobile: string | null }[];
  returnId?: string;
}) {
  const t = useTranslations('receiptBooks');
  const [result, submit, pending] = useActionState(async (_previous: string | null, form: FormData) => {
    try {
      return await updateReceiptBookAction(slug, form);
    } catch {
      return 'failed';
    }
  }, null);

  const success = result === 'assigned' || result === 'returned';
  return (
    <form action={submit} className={returnId ? 'grid gap-1' : 'grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-2'}>
      {returnId ? <>
        <input type="hidden" name="action" value="return" />
        <input type="hidden" name="id" value={returnId} />
      </> : <>
        <SearchablePicker label={t('receiver')} name="membershipId" testId="receipt-book-receiver"
          required defaultValue={members?.[0]?.membershipId}
          options={members?.map(({ membershipId, name, mobile }) => ({ id: membershipId, label: name, detail: mobile })) ?? []} />
        <label className="grid gap-1 text-sm font-medium">
          {t('bookNumber')}
          <Input name="bookNumber" maxLength={60} required />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          {t('pageFrom')}
          <Input name="pageFrom" type="number" min={1} max={999999} required />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          {t('pageTo')}
          <Input name="pageTo" type="number" min={1} max={999999} required />
        </label>
      </>}
      <Button type="submit" disabled={pending} variant={returnId ? 'outline' : 'default'}
        data-testid={returnId ? 'receipt-book-return' : 'receipt-book-assign'}>
        {pending ? t('saving') : t(returnId ? 'return' : 'assign')}
      </Button>
      {result && <p role={success ? 'status' : 'alert'} className={success ? 'text-sm text-brand' : 'text-sm text-expense'}>
        {t(`result.${result}`)}
      </p>}
    </form>
  );
}
