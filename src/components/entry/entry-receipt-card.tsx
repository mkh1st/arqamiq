'use client';

import { CheckCircle2, FileText, PlusCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { Link } from '@/i18n/navigation';
import { amountInWords } from '@/lib/bn-words';

export interface EntryReceiptSummary {
  slug: string;
  locale: 'bn' | 'en';
  type: 'income' | 'expense';
  amount: number;
  entryId: string;
  receiptId: string | null;
  receiptNo: string | null;
  entryDate: string;
  fundLabel: string;
  headLabel: string;
  subtypeLabel: string | null;
  methodLabel: string;
  payerName: string | null;
  replay: boolean;
}

export function EntryReceiptCard({
  summary,
  onAnother,
}: {
  summary: EntryReceiptSummary;
  onAnother: () => void;
}) {
  const t = useTranslations('entry');
  const tRcpt = useTranslations('receipt');
  const tUi = useTranslations('ui');
  const words = amountInWords(summary.amount, summary.locale);

  return (
    <section
      data-testid="entry-receipt-card"
      className="flex flex-col gap-5 rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs"
    >
      <div className="flex items-start gap-3 rounded-xl bg-brand-soft p-3.5 text-brand">
        <CheckCircle2 aria-hidden="true" className="mt-0.5 size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <p data-testid="entry-saved-banner" className="text-base font-semibold">
            {summary.replay ? t('receipt.replayBanner') : t('receipt.savedBanner')}
          </p>
          <p data-testid="entry-receipt-no" className="mt-0.5 text-sm font-medium tabular-nums">
            {summary.receiptNo ? `${t('receipt.numberLabel')}: ${summary.receiptNo}` : `${t('receipt.expenseRefLabel')}: ${summary.entryId}`}
          </p>
        </div>
      </div>

      <div className="flex flex-col items-center gap-1 rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-4 text-center">
        <Money
          value={summary.amount}
          locale={summary.locale}
          kind={summary.type}
          kindLabel={tUi(`moneyKind.${summary.type}`)}
          className="text-2xl"
        />
        <p data-testid="entry-amount-words" className="text-sm text-slate-600">
          {t('receipt.inWords')}: {words}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-slate-500">{t('confirmFields.fund')}</dt>
        <dd className="text-right font-medium text-slate-900">{summary.fundLabel}</dd>

        <dt className="text-slate-500">{t('confirmFields.head')}</dt>
        <dd className="text-right font-medium text-slate-900">
          {summary.headLabel}
          {summary.subtypeLabel ? ` · ${summary.subtypeLabel}` : ''}
        </dd>

        <dt className="text-slate-500">{t('confirmFields.method')}</dt>
        <dd className="text-right font-medium text-slate-900">{summary.methodLabel}</dd>

        <dt className="text-slate-500">{t('confirmFields.date')}</dt>
        <dd className="text-right font-medium tabular-nums text-slate-900">{summary.entryDate}</dd>

        {summary.payerName && (
          <>
            <dt className="text-slate-500">{t('confirmFields.payer')}</dt>
            <dd className="text-right font-medium text-slate-900">{summary.payerName}</dd>
          </>
        )}
      </dl>

      <div className="flex flex-col gap-2.5 pt-1">
        {summary.receiptId && (
          <Button asChild variant="secondary" size="lg" className="w-full">
            <Link href={`/t/${summary.slug}/receipts/${summary.receiptId}`} data-testid="entry-view-receipt-link">
              <FileText aria-hidden="true" className="size-4" />
              <span>{tRcpt('actions.viewFull')}</span>
            </Link>
          </Button>
        )}
        <Button type="button" size="lg" data-testid="entry-another-btn" onClick={onAnother} className="w-full">
          <PlusCircle aria-hidden="true" className="size-5" />
          <span>{t('receipt.anotherEntry')}</span>
        </Button>
        <Button asChild variant="outline" size="lg" className="w-full">
          <Link href={`/t/${summary.slug}`}>{t('receipt.backToHome')}</Link>
        </Button>
      </div>
    </section>
  );
}
