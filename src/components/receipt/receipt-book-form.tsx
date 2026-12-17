'use client';

import { useActionState, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchablePicker } from '@/components/ui/searchable-picker';
import { formatTaka, normalizeDigits } from '@/lib/money';
import { updateReceiptBookAction } from '@/server/receipt-books/actions';

type Mode =
  | { action: 'create' }
  | { action: 'complete'; bookId: string }
  | { action: 'assign'; bookId: string; from: number; to: number; members: { id: string; label: string }[] }
  | { action: 'return'; assignmentId: string; from: number; to: number; pages: number[]; amount: number | null; verification: string };

function missingRanges(from: number, to: number, pages: number[], format: Intl.NumberFormat) {
  const result: string[] = [];
  let next = from;
  for (const page of [...pages.filter((page) => page <= to), to + 1]) {
    if (page > next) result.push(page === next + 1 ? format.format(next) : `${format.format(next)}–${format.format(page - 1)}`);
    next = page + 1;
  }
  return result.join(', ');
}

function Form({ slug, mode, close }: { slug: string; mode: Mode; close: () => void }) {
  const t = useTranslations('receiptBooks');
  const locale = useLocale() === 'en' ? 'en' : 'bn';
  const format = new Intl.NumberFormat(locale, { useGrouping: false });
  const [paperPage, setPaperPage] = useState('');
  const [unused, setUnused] = useState(false);
  const [result, submit, pending] = useActionState(async (_: Awaited<ReturnType<typeof updateReceiptBookAction>> | null, form: FormData) => {
    const value = await updateReceiptBookAction(slug, form);
    if (value === 'created' || value === 'assigned' || value === 'returned' || value === 'completed') close();
    return value;
  }, null);
  const pageField = (name: 'pageFrom' | 'pageTo') => (
    <label className="grid gap-1 text-sm font-medium">{t(name)}
      <Input name={name} inputMode="numeric" maxLength={6} required />
    </label>
  );

  return (
    <form action={submit} className="grid gap-3">
      <input type="hidden" name="action" value={mode.action} />
      {mode.action === 'create' && <>
        <label className="grid gap-1 text-sm font-medium">{t('bookNumber')}
          <Input name="bookNumber" maxLength={60} required />
        </label>
        <div className="grid grid-cols-2 gap-2">{pageField('pageFrom')}{pageField('pageTo')}</div>
      </>}
      {mode.action === 'assign' && <>
        <input type="hidden" name="bookId" value={mode.bookId} />
        <p>{t('pageRange', { from: format.format(mode.from), to: format.format(mode.to) })}</p>
        <SearchablePicker label={t('receiver')} name="membershipId" testId="receipt-book-receiver"
          required options={mode.members} />
      </>}
      {mode.action === 'complete' && <>
        <input type="hidden" name="bookId" value={mode.bookId} />
        <p>{t('completeWarning')}</p>
      </>}
      {mode.action === 'return' && <>
        <input type="hidden" name="assignmentId" value={mode.assignmentId} />
        <input type="hidden" name="verification" value={mode.verification} />
        <p>{t('pageRange', { from: format.format(mode.from), to: format.format(mode.to) })}</p>
        <p className="break-words">{t('recordedPages', { pages: mode.pages.map((page) => format.format(page)).join(', ') || t('none') })}</p>
        <p>{mode.amount === null ? t('result.amountTooLarge') : t('collected', { amount: formatTaka(mode.amount, locale) })}</p>
        {mode.pages.length === 0 && <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="unused" className="size-5" checked={unused}
            onChange={(event) => setUnused(event.target.checked)} />
          {t('unused')}
        </label>}
        {!unused && <>
        <label className="grid gap-1 text-sm font-medium">{t('lastUsedPage')}
          <Input name="lastUsedPage" inputMode="numeric" maxLength={6} value={paperPage}
            onChange={(event) => setPaperPage(event.target.value)} required />
        </label>
        <p className="break-words" aria-live="polite">{t('gaps', {
          pages: missingRanges(mode.from, Math.min(mode.to, Number(normalizeDigits(paperPage)) || 0), mode.pages, format) || t('none'),
        })}</p>
        </>}
        <label className="grid gap-1 text-sm font-medium">{t('note')}
          <Input name="note" maxLength={1000} />
        </label>
      </>}
      <Button type="submit" disabled={pending} data-testid={`receipt-book-${mode.action}-submit`}>
        {pending ? t('saving') : t(mode.action)}
      </Button>
      {result && <p role="alert" className="text-sm text-expense">{t(`result.${result}`)}</p>}
    </form>
  );
}

export function ReceiptBookForm({ slug, mode }: { slug: string; mode: Mode }) {
  const t = useTranslations('receiptBooks');
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <Button type="button" variant={mode.action === 'create' ? 'default' : 'outline'}
      onClick={() => setOpen(true)} data-testid={`receipt-book-${mode.action}`}>{t(mode.action)}</Button>
    <BottomSheet open={open} onClose={close} title={t(mode.action)} closeLabel={t('close')}>
      {open && <Form slug={slug} mode={mode} close={close} />}
    </BottomSheet>
  </>;
}
