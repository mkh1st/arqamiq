'use client';

import { ArrowLeft, FileText, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { Link, useRouter } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import type { LoanDetailDto } from '@/server/ledger/loan';
import { ReverseLoanEntrySheet, SettleLoanSheet } from './loan-sheets';

export function LoanDetailView({
  slug,
  locale,
  detail,
}: {
  slug: string;
  locale: 'bn' | 'en';
  detail: LoanDetailDto;
}) {
  const t = useTranslations('loans');
  const tUi = useTranslations('ui');
  const router = useRouter();

  const [settleOpen, setSettleOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<{ entryId: string; label: string; amount: number } | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const { loan, partySummary } = detail;
  const partyDisplay = displayName({ name: loan.partyName, nameBn: loan.partyNameBn }, locale);
  const fundDisplay = displayName({ name: loan.fundName, nameBn: loan.fundNameBn }, locale);

  const handleSuccess = (msg: string) => {
    setSettleOpen(false);
    setReverseTarget(null);
    setBanner(msg);
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Link
          href={`/t/${slug}/loans`}
          data-testid="back-to-loans"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-slate-700 hover:text-slate-900"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          <span>{t('actions.backToLoans')}</span>
        </Link>
      </div>

      {banner && (
        <div
          role="status"
          aria-live="polite"
          data-testid="loan-detail-banner"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-900"
        >
          {banner}
        </div>
      )}

      {/* Loan overview card */}
      <section
        data-testid="loan-detail-card"
        className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {loan.direction === 'borrow' ? t('detail.directionBorrow') : t('detail.directionLend')}
            </p>
            <h2 data-testid="loan-detail-party" className="mt-0.5 text-xl font-bold text-slate-900">
              {partyDisplay}
            </h2>
          </div>
          {loan.isReversed ? (
            <span
              data-testid="loan-detail-status"
              className="rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-800"
            >
              {t('list.reversedBadge')}
            </span>
          ) : loan.status === 'settled' ? (
            <span
              data-testid="loan-detail-status"
              className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800"
            >
              {t('list.settledBadge')}
            </span>
          ) : loan.isOverdue ? (
            <span
              data-testid="loan-detail-status"
              className="rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-800"
            >
              {t('list.overdueBadge')}
            </span>
          ) : (
            <span
              data-testid="loan-detail-status"
              className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900"
            >
              {t('list.openBadge')}
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center">
          <div>
            <span className="block text-[11px] text-slate-500">{t('list.principal')}</span>
            <span data-testid="loan-detail-principal" className="text-sm font-semibold tabular-nums text-slate-900">
              {formatTaka(loan.principal, locale)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-slate-500">
              {loan.direction === 'borrow' ? t('list.repaid') : t('list.collected')}
            </span>
            <span data-testid="loan-detail-repaid" className="text-sm font-semibold tabular-nums text-slate-900">
              {formatTaka(loan.repaidAmount, locale)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-slate-500">{t('list.remaining')}</span>
            <span data-testid="loan-detail-remaining" className="text-sm font-bold tabular-nums text-slate-900">
              {formatTaka(loan.isReversed ? 0 : loan.remainingAmount, locale)}
            </span>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
          <dt className="text-slate-500">{t('detail.fundLabel')}</dt>
          <dd className="text-right font-medium text-slate-900">{fundDisplay}</dd>

          <dt className="text-slate-500">{t('detail.openedOnLabel')}</dt>
          <dd className="text-right font-medium tabular-nums text-slate-900">{loan.openedOn}</dd>

          <dt className="text-slate-500">{t('detail.dueOnLabel')}</dt>
          <dd className="text-right font-medium tabular-nums text-slate-900">
            {loan.dueOn ?? t('detail.noDueDate')}
          </dd>

          {detail.openPaymentMethodLabel && (
            <>
              <dt className="text-slate-500">{t('detail.methodLabel')}</dt>
              <dd className="text-right font-medium text-slate-900">{detail.openPaymentMethodLabel}</dd>
            </>
          )}

          {detail.openActorName && (
            <>
              <dt className="text-slate-500">{t('detail.recordedByLabel')}</dt>
              <dd className="text-right font-medium text-slate-900">{detail.openActorName}</dd>
            </>
          )}

          {loan.note && (
            <>
              <dt className="text-slate-500">{t('detail.noteLabel')}</dt>
              <dd className="text-right font-medium text-slate-900">{loan.note}</dd>
            </>
          )}
        </dl>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!loan.isReversed && loan.status === 'open' && detail.writable && (
            <Button
              type="button"
              size="lg"
              data-testid="loan-detail-settle-btn"
              onClick={() => {
                setBanner(null);
                setSettleOpen(true);
              }}
            >
              {loan.direction === 'borrow' ? t('actions.repay') : t('actions.collect')}
            </Button>
          )}
          {loan.openReceiptId && (
            <Link
              href={`/t/${slug}/receipts/${loan.openReceiptId}`}
              data-testid="loan-detail-open-receipt"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-brand hover:bg-brand-soft"
            >
              <FileText aria-hidden="true" className="size-4" />
              <span>{loan.openReceiptNo ?? t('detail.openReceiptLabel')}</span>
            </Link>
          )}
          {detail.canReverseOpen && (
            <Button
              type="button"
              variant="outline"
              data-testid="loan-open-reverse-btn"
              onClick={() =>
                setReverseTarget({
                  entryId: loan.openEntryId,
                  label: loan.direction === 'borrow' ? t('detail.directionBorrow') : t('detail.directionLend'),
                  amount: loan.principal,
                })
              }
              className="ml-auto min-h-11 border-rose-200 text-expense hover:bg-rose-50"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              <span>{t('actions.reverse')}</span>
            </Button>
          )}
        </div>
      </section>

      {/* Per-party outstanding summary */}
      <section
        data-testid="loan-detail-party-summary"
        className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4"
      >
        <h3 className="text-sm font-semibold text-slate-900">
          {t('detail.partySummaryTitle', { party: partyDisplay })}
        </h3>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-xl bg-slate-50 p-3">
            <span className="block text-xs text-slate-500">{t('partySummary.borrowOutstanding')}</span>
            <span data-testid="party-summary-borrow-outstanding" className="font-semibold tabular-nums text-slate-900">
              {formatTaka(partySummary.borrowOutstanding, locale)}
            </span>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <span className="block text-xs text-slate-500">{t('partySummary.lendOutstanding')}</span>
            <span data-testid="party-summary-lend-outstanding" className="font-semibold tabular-nums text-slate-900">
              {formatTaka(partySummary.lendOutstanding, locale)}
            </span>
          </div>
        </div>
      </section>

      {/* Repayment / collection timeline */}
      <section className="flex flex-col gap-3">
        <h3 className="text-base font-semibold text-slate-900">{t('detail.timelineTitle')}</h3>
        {detail.payments.length === 0 ? (
          <EmptyState title={t('detail.timelineEmpty')} />
        ) : (
          <ul data-testid="loan-timeline" className="flex flex-col gap-2.5">
            {detail.payments.map((p) => {
              const isReversalRow = p.amount < 0;
              const label = isReversalRow
                ? t('detail.reversalEntryLabel')
                : loan.direction === 'borrow'
                  ? t('detail.repayEntryLabel')
                  : t('detail.collectEntryLabel');
              return (
                <li
                  key={p.paymentId}
                  data-testid="loan-timeline-row"
                  data-entry-id={p.entryId}
                  className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">{label}</span>
                        {isReversalRow && (
                          <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
                            {t('detail.reversalBadge')}
                          </span>
                        )}
                        {!isReversalRow && p.isReversed && (
                          <span
                            data-testid={`payment-reversed-${p.entryId}`}
                            className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800"
                          >
                            {t('detail.reversedBadge')}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">
                        <span className="tabular-nums">{p.entryDate}</span>
                        {p.paymentMethodLabel ? ` · ${p.paymentMethodLabel}` : ''}
                        {p.actorName ? ` · ${p.actorName}` : ''}
                      </p>
                    </div>
                    <Money
                      value={p.amount}
                      locale={locale}
                      kind="neutral"
                      kindLabel={tUi('moneyKind.neutral')}
                      showSign={false}
                      showIcon={false}
                    />
                  </div>

                  {(p.memo || p.reversalReason) && (
                    <p className="text-xs text-slate-600">{p.reversalReason ?? p.memo}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {p.receiptId && (
                      <Link
                        href={`/t/${slug}/receipts/${p.receiptId}`}
                        data-testid={`loan-payment-receipt-${p.entryId}`}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-medium text-brand hover:bg-brand-soft"
                      >
                        <FileText aria-hidden="true" className="size-3.5" />
                        <span>{p.receiptNo ?? t('actions.viewReceipt')}</span>
                        {p.receiptVoided && (
                          <span className="text-rose-700">({t('detail.voidedReceiptBadge')})</span>
                        )}
                      </Link>
                    )}
                    {p.canReverse && (
                      <Button
                        type="button"
                        variant="outline"
                        data-testid={`loan-payment-reverse-${p.entryId}`}
                        onClick={() =>
                          setReverseTarget({
                            entryId: p.entryId,
                            label,
                            amount: p.amount,
                          })
                        }
                        className="ml-auto min-h-11 border-rose-200 text-expense hover:bg-rose-50"
                      >
                        <RotateCcw aria-hidden="true" className="size-3.5" />
                        <span>{t('actions.reverse')}</span>
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <SettleLoanSheet
        loan={settleOpen ? loan : null}
        onClose={() => setSettleOpen(false)}
        slug={slug}
        locale={locale}
        today={detail.today}
        minDate={detail.minDate}
        paymentMethods={detail.paymentMethods}
        accountBalances={detail.accountBalances}
        onSuccess={handleSuccess}
      />

      <ReverseLoanEntrySheet
        target={reverseTarget}
        onClose={() => setReverseTarget(null)}
        slug={slug}
        locale={locale}
        onSuccess={handleSuccess}
      />
    </div>
  );
}
