'use client';

import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  FileText,
  HandCoins,
  Plus,
  Users,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { Link, useRouter } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { LoanItemDto, LoansWorkspaceDto } from '@/server/ledger/loan';
import { OpenLoanSheet, SettleLoanSheet } from './loan-sheets';

export function LoansView({
  slug,
  locale,
  canManageParties,
  data,
}: {
  slug: string;
  locale: 'bn' | 'en';
  canManageParties: boolean;
  data: LoansWorkspaceDto;
}) {
  const t = useTranslations('loans');
  const tUi = useTranslations('ui');
  const router = useRouter();

  const [tab, setTab] = useState<'borrow' | 'lend'>('borrow');
  const [openSheetDirection, setOpenSheetDirection] = useState<'borrow' | 'lend' | null>(null);
  const [settleTarget, setSettleTarget] = useState<LoanItemDto | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const countFmt = useMemo(
    () => new Intl.NumberFormat(locale === 'en' ? 'en-IN' : 'bn-BD'),
    [locale],
  );

  const hasSetup = data.funds.length > 0 && data.parties.length > 0 && data.paymentMethods.length > 0;
  const canCreate = data.writable && hasSetup;

  const filteredLoans = useMemo(
    () => data.loans.filter((l) => l.direction === tab),
    [data.loans, tab],
  );

  const filteredPartySummaries = useMemo(() => {
    return data.partySummaries.filter((p) =>
      tab === 'borrow'
        ? p.borrowPrincipal > 0 || p.borrowOutstanding > 0
        : p.lendPrincipal > 0 || p.lendOutstanding > 0,
    );
  }, [data.partySummaries, tab]);

  const handleActionSuccess = (msg: string) => {
    setOpenSheetDirection(null);
    setSettleTarget(null);
    setBanner(msg);
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-5">
      {!data.writable && (
        <div
          role="status"
          data-testid="loans-readonly-notice"
          className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          {t('readonlyNotice')}
        </div>
      )}

      {banner && (
        <div
          role="status"
          aria-live="polite"
          data-testid="loans-status-banner"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-900"
        >
          {banner}
        </div>
      )}

      {/* Workspace summary */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div data-testid="loans-summary-borrowed" className="flex flex-col gap-1 rounded-2xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-medium text-slate-600">{t('summary.borrowedOpen')}</span>
          <Money
            value={data.summary.totalBorrowedOpen}
            locale={locale}
            kind={data.summary.totalBorrowedOpen > 0 ? 'expense' : 'neutral'}
            kindLabel={tUi('moneyKind.neutral')}
            showSign={false}
            showIcon={false}
            className="text-xl text-slate-900"
          />
        </div>
        <div data-testid="loans-summary-lent" className="flex flex-col gap-1 rounded-2xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-medium text-slate-600">{t('summary.lentOpen')}</span>
          <Money
            value={data.summary.totalLentOpen}
            locale={locale}
            kind={data.summary.totalLentOpen > 0 ? 'income' : 'neutral'}
            kindLabel={tUi('moneyKind.neutral')}
            showSign={false}
            showIcon={false}
            className="text-xl text-slate-900"
          />
        </div>
      </section>

      {data.summary.overdueCount > 0 && (
        <div
          role="status"
          data-testid="loans-overdue-banner"
          className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm font-medium text-rose-900"
        >
          <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-expense" />
          <span>
            {t('summary.overdueCount', {
              count: locale === 'en' ? data.summary.overdueCount : countFmt.format(data.summary.overdueCount),
            })}
          </span>
        </div>
      )}

      {data.parties.length === 0 ? (
        <EmptyState
          title={t('noPartiesTitle')}
          description={t('noPartiesDesc')}
          icon={<Users aria-hidden="true" className="size-6" />}
          action={
            canManageParties ? (
              <Button asChild size="lg">
                <Link href={`/t/${slug}/settings/modules`} data-testid="loans-manage-parties-link">
                  {t('managePartiesLink')}
                </Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {/* Primary action bar */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Button
              type="button"
              size="lg"
              data-testid="open-borrow-btn"
              disabled={!canCreate}
              onClick={() => {
                setBanner(null);
                setOpenSheetDirection('borrow');
              }}
              className="w-full"
            >
              <ArrowDownLeft aria-hidden="true" className="size-4" />
              <span>{t('actions.openBorrow')}</span>
            </Button>
            <Button
              type="button"
              size="lg"
              variant="secondary"
              data-testid="open-lend-btn"
              disabled={!canCreate}
              onClick={() => {
                setBanner(null);
                setOpenSheetDirection('lend');
              }}
              className="w-full"
            >
              <ArrowUpRight aria-hidden="true" className="size-4" />
              <span>{t('actions.openLend')}</span>
            </Button>
          </div>

          {/* Borrow / Lend tabs */}
          <div
            role="tablist"
            aria-label={t('title')}
            className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'borrow'}
              data-testid="tab-borrow"
              onClick={() => setTab('borrow')}
              className={cn(
                'min-h-11 rounded-lg px-3 text-sm font-semibold transition-colors',
                tab === 'borrow'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {t('tabs.borrow')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'lend'}
              data-testid="tab-lend"
              onClick={() => setTab('lend')}
              className={cn(
                'min-h-11 rounded-lg px-3 text-sm font-semibold transition-colors',
                tab === 'lend'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {t('tabs.lend')}
            </button>
          </div>

          {/* Party-level outstanding summary */}
          {filteredPartySummaries.length > 0 && (
            <section className="flex flex-col gap-2.5">
              <h2 className="text-base font-semibold text-slate-900">{t('partySummary.title')}</h2>
              <ul data-testid="party-summary-list" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {filteredPartySummaries.map((ps) => {
                  const outstanding = tab === 'borrow' ? ps.borrowOutstanding : ps.lendOutstanding;
                  const openCount = tab === 'borrow' ? ps.openBorrowCount : ps.openLendCount;
                  return (
                    <li
                      key={ps.partyId}
                      data-testid={`party-summary-${ps.partyId}`}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">
                          {displayName({ name: ps.partyName, nameBn: ps.partyNameBn }, locale)}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {t(`partyTypes.${ps.partyType}`)}
                          {openCount > 0 &&
                            ` · ${t('partySummary.openLoans', {
                              count: locale === 'en' ? openCount : countFmt.format(openCount),
                            })}`}
                        </p>
                      </div>
                      <div className="text-right">
                        <span className="block text-[11px] text-slate-500">
                          {tab === 'borrow' ? t('partySummary.borrowOutstanding') : t('partySummary.lendOutstanding')}
                        </span>
                        <span
                          data-testid={`party-outstanding-${ps.partyId}`}
                          className="font-semibold tabular-nums text-slate-900"
                        >
                          {formatTaka(outstanding, locale)}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Individual loans list */}
          {filteredLoans.length === 0 ? (
            <EmptyState
              title={tab === 'borrow' ? t('list.emptyBorrow') : t('list.emptyLend')}
              icon={<HandCoins aria-hidden="true" className="size-6" />}
              action={
                canCreate ? (
                  <Button
                    type="button"
                    size="lg"
                    onClick={() => setOpenSheetDirection(tab)}
                  >
                    <Plus aria-hidden="true" className="size-4" />
                    <span>{tab === 'borrow' ? t('actions.openBorrow') : t('actions.openLend')}</span>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <ul data-testid="loans-list" className="flex flex-col gap-3">
              {filteredLoans.map((loan) => {
                const partyDisplay = displayName({ name: loan.partyName, nameBn: loan.partyNameBn }, locale);
                const fundDisplay = displayName({ name: loan.fundName, nameBn: loan.fundNameBn }, locale);
                return (
                  <li
                    key={loan.id}
                    data-testid="loan-card"
                    data-loan-id={loan.id}
                    className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/t/${slug}/loans/${loan.id}`}
                            data-testid={`loan-detail-link-${loan.id}`}
                            className="inline-flex items-center gap-1 font-semibold text-slate-900 hover:text-brand"
                          >
                            <span>{partyDisplay}</span>
                            <ChevronRight aria-hidden="true" className="size-4 text-slate-400" />
                          </Link>
                          {loan.isReversed ? (
                            <span
                              data-testid={`loan-status-${loan.id}`}
                              className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800"
                            >
                              {t('list.reversedBadge')}
                            </span>
                          ) : loan.status === 'settled' ? (
                            <span
                              data-testid={`loan-status-${loan.id}`}
                              className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800"
                            >
                              {t('list.settledBadge')}
                            </span>
                          ) : loan.isOverdue ? (
                            <span
                              data-testid={`loan-status-${loan.id}`}
                              className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800"
                            >
                              {t('list.overdueBadge')}
                            </span>
                          ) : (
                            <span
                              data-testid={`loan-status-${loan.id}`}
                              className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900"
                            >
                              {t('list.openBadge')}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-slate-600">
                          {fundDisplay} · {t('list.openedOn', { date: loan.openedOn })}
                          {loan.dueOn ? ` · ${t('list.dueOn', { date: loan.dueOn })}` : ''}
                        </p>
                      </div>

                      <div className="text-right">
                        <span className="block text-[11px] text-slate-500">{t('list.remaining')}</span>
                        <span
                          data-testid={`loan-remaining-${loan.id}`}
                          className="text-base font-bold tabular-nums text-slate-900"
                        >
                          {formatTaka(loan.isReversed ? 0 : loan.remainingAmount, locale)}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                      <div>
                        <span className="text-slate-500">{t('list.principal')}: </span>
                        <span className="font-semibold tabular-nums text-slate-900">
                          {formatTaka(loan.principal, locale)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500">
                          {loan.direction === 'borrow' ? t('list.repaid') : t('list.collected')}:{' '}
                        </span>
                        <span className="font-semibold tabular-nums text-slate-900">
                          {formatTaka(loan.repaidAmount, locale)}
                        </span>
                      </div>
                    </div>

                    {loan.note && <p className="text-xs text-slate-600">{loan.note}</p>}

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {!loan.isReversed && loan.status === 'open' && data.writable && (
                        <Button
                          type="button"
                          data-testid={`loan-settle-btn-${loan.id}`}
                          onClick={() => {
                            setBanner(null);
                            setSettleTarget(loan);
                          }}
                          className="min-h-11"
                        >
                          {loan.direction === 'borrow' ? t('actions.repay') : t('actions.collect')}
                        </Button>
                      )}
                      {loan.openReceiptId && (
                        <Link
                          href={`/t/${slug}/receipts/${loan.openReceiptId}`}
                          data-testid={`loan-open-receipt-${loan.id}`}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-medium text-brand hover:bg-brand-soft"
                        >
                          <FileText aria-hidden="true" className="size-3.5" />
                          <span>{loan.openReceiptNo ?? t('actions.viewReceipt')}</span>
                        </Link>
                      )}
                      <Link
                        href={`/t/${slug}/loans/${loan.id}`}
                        className="ml-auto inline-flex min-h-11 items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <span>{t('actions.viewDetail')}</span>
                        <ChevronRight aria-hidden="true" className="size-3.5" />
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {openSheetDirection && (
        <OpenLoanSheet
          open
          direction={openSheetDirection}
          onClose={() => setOpenSheetDirection(null)}
          slug={slug}
          locale={locale}
          today={data.today}
          minDate={data.minDate}
          funds={data.funds}
          parties={data.parties}
          paymentMethods={data.paymentMethods}
          accountBalances={data.accountBalances}
          onSuccess={handleActionSuccess}
        />
      )}

      <SettleLoanSheet
        loan={settleTarget}
        onClose={() => setSettleTarget(null)}
        slug={slug}
        locale={locale}
        today={data.today}
        minDate={data.minDate}
        paymentMethods={data.paymentMethods}
        accountBalances={data.accountBalances}
        onSuccess={handleActionSuccess}
      />
    </div>
  );
}
