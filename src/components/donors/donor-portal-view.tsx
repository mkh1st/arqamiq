'use client';

import {
  AlertTriangle,
  Building2,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Minus,
  Package,
  ReceiptText,
  X,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { BanglaQrCard } from '@/components/payments/bangla-qr-card';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { Link } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { cn } from '@/lib/utils';
import type {
  DonorPortalDataDto,
  DonorPortalDonationDto,
  DonorPortalPledgeDto,
} from '@/server/donors/portal';
import type { MatrixCellStatus, PledgeStatus } from '@/server/ledger/pledge';

function cellClasses(status: MatrixCellStatus): string {
  switch (status) {
    case 'paid':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'partial':
      return 'border-amber-300 bg-amber-50 text-amber-950';
    case 'unpaid':
      return 'border-rose-300 bg-rose-50 text-rose-900';
    case 'waived':
    case 'not_yet':
      return 'border-slate-200 bg-slate-50 text-slate-600';
  }
}

function CellSymbol({ status }: { status: MatrixCellStatus }) {
  switch (status) {
    case 'paid':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <Check className="size-3.5" />
          <span>✓</span>
        </span>
      );
    case 'partial':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <CircleDot className="size-3.5" />
          <span>◐</span>
        </span>
      );
    case 'unpaid':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <X className="size-3.5" />
          <span>✗</span>
        </span>
      );
    case 'waived':
    case 'not_yet':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-semibold">
          <Minus className="size-3.5" />
          <span>—</span>
        </span>
      );
  }
}

function pledgeStatusBadgeClass(status: PledgeStatus): string {
  switch (status) {
    case 'active':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'paused':
      return 'border-amber-300 bg-amber-50 text-amber-950';
    case 'cancelled':
      return 'border-slate-300 bg-slate-100 text-slate-700';
    case 'completed':
      return 'border-brand/30 bg-brand-soft text-brand';
  }
}

function formatEntryDate(entryDate: string, locale: 'bn' | 'en'): string {
  const [y, m, d] = entryDate.split('-').map(Number);
  if (!y || !m || !d) return entryDate;
  const dt = new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-BD' : 'bn-BD', {
    dateStyle: 'medium',
    timeZone: 'Asia/Dhaka',
  }).format(dt);
}

function formatQty(milli: number, locale: 'bn' | 'en'): string {
  const val = milli / 1000;
  return new Intl.NumberFormat(locale === 'en' ? 'en-BD' : 'bn-BD', {
    maximumFractionDigits: 3,
  }).format(val);
}

export function DonorPortalView({
  data,
  locale,
  bkashCheckout,
  transferForm,
}: {
  data: DonorPortalDataDto;
  locale: 'bn' | 'en';
  bkashCheckout?: React.ReactNode;
  transferForm?: React.ReactNode;
}) {
  const t = useTranslations('donorPortal.portal');
  const tPledges = useTranslations('pledges');
  const tUi = useTranslations('ui');

  const numFmt = new Intl.NumberFormat(locale === 'en' ? 'en-IN' : 'bn-BD', { useGrouping: false });
  const countFmt = new Intl.NumberFormat(locale === 'en' ? 'en-IN' : 'bn-BD');
  const formatYear = (y: number) => (locale === 'en' ? String(y) : numFmt.format(y));
  const formatCount = (n: number) => (locale === 'en' ? String(n) : countFmt.format(n));

  const instTitle = displayName(data.institution, locale);
  const donorTitle = displayName(data.donor, locale);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-6">
      {/* Institution + Donor Profile Card */}
      <section
        aria-labelledby="donor-profile-heading"
        data-testid="donor-profile-card"
        className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand-soft px-2.5 py-0.5 text-xs font-semibold text-brand">
                <Building2 aria-hidden="true" className="size-3.5" />
                <span>{instTitle}</span>
              </span>
              <span
                data-testid="donor-portal-code-badge"
                className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-800"
              >
                {t('donorIdLabel', { code: data.donor.donorCode })}
              </span>
            </div>
            <h1 id="donor-profile-heading" data-testid="donor-portal-name" className="mt-2 text-xl font-bold text-slate-900">
              {donorTitle}
            </h1>
            {data.institution.address && (
              <p className="mt-0.5 text-sm text-slate-600">{data.institution.address}</p>
            )}
          </div>
        </div>

        {/* Summary Metrics */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <p className="text-xs font-medium text-slate-600">{t('summary.totalDonated')}</p>
            <p className="mt-1 text-lg font-bold text-emerald-800 tabular-nums" data-testid="donor-summary-total">
              {formatTaka(data.summary.totalDonatedPoisha, locale)}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {t('summary.donationsCount', { count: data.summary.donationCount })}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <p className="text-xs font-medium text-slate-600">{t('summary.activePledges')}</p>
            <p className="mt-1 text-lg font-bold text-slate-900 tabular-nums" data-testid="donor-summary-pledges">
              {formatCount(data.summary.activePledgeCount)}
            </p>
          </div>

          <div className="col-span-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:col-span-1">
            <p className="text-xs font-medium text-slate-600">{t('summary.arrears')}</p>
            <p
              className={cn(
                'mt-1 text-lg font-bold tabular-nums',
                data.summary.arrearsCount > 0 ? 'text-rose-800' : 'text-emerald-800',
              )}
              data-testid="donor-summary-arrears"
            >
              {formatCount(data.summary.arrearsCount)}
            </p>
            {data.summary.arrearsAmount > 0 && (
              <p className="mt-0.5 text-xs text-rose-700 tabular-nums">
                {formatTaka(data.summary.arrearsAmount, locale)}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Pledge Matrix Section */}
      <section aria-labelledby="donor-pledges-heading" data-testid="donor-pledges-section" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="donor-pledges-heading" className="text-lg font-bold text-slate-900">
            {t('pledges.title')}
          </h2>

          {/* Year selector */}
          <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1">
            <Link
              href={`/d?year=${Math.max(2000, data.year - 1)}`}
              aria-label={t('pledges.prevYear')}
              data-testid="donor-year-prev"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              <ChevronLeft aria-hidden="true" className="size-5" />
            </Link>
            <span
              data-testid="donor-year-display"
              className="min-w-16 text-center text-sm font-semibold text-slate-900 tabular-nums"
            >
              {formatYear(data.year)}
            </span>
            <Link
              href={`/d?year=${Math.min(2100, data.year + 1)}`}
              aria-label={t('pledges.nextYear')}
              data-testid="donor-year-next"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              <ChevronRight aria-hidden="true" className="size-5" />
            </Link>
          </div>
        </div>

        {/* Status legend (never color alone) */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700" aria-label={t('pledges.title')}>
          {(['paid', 'partial', 'unpaid', 'waived'] as const).map((status) => (
            <span
              key={status}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-medium',
                cellClasses(status),
              )}
            >
              <CellSymbol status={status} />
              <span>{tPledges(`cellStatus.${status}`)}</span>
            </span>
          ))}
        </div>

        {data.pledges.length === 0 ? (
          <EmptyState
            title={t('pledges.emptyTitle')}
            description={t('pledges.emptyDesc')}
            icon={<CalendarCheck aria-hidden="true" className="size-6" />}
          />
        ) : (
          <div className="flex flex-col gap-4">
            {data.pledges.map((pledge) => (
              <PledgeMatrixCard
                key={pledge.id}
                pledge={pledge}
                locale={locale}
                t={t}
                tPledges={tPledges}
              />
            ))}
          </div>
        )}
      </section>

      {/* Donation History & Receipts Section */}
      <section aria-labelledby="donor-history-heading" data-testid="donor-history-section" className="flex flex-col gap-3">
        <h2 id="donor-history-heading" className="text-lg font-bold text-slate-900">
          {t('history.title')}
        </h2>

        {data.donations.length === 0 ? (
          <EmptyState
            title={t('history.emptyTitle')}
            description={t('history.emptyDesc')}
            icon={<ReceiptText aria-hidden="true" className="size-6" />}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {data.donations.map((item) => (
              <DonationHistoryCard
                key={item.entryId}
                item={item}
                locale={locale}
                t={t}
                tUi={tUi}
              />
            ))}
          </div>
        )}
      </section>

      {data.banglaQrMethods.length > 0 && (
        <section aria-labelledby="donor-qr-heading" data-testid="donor-bangla-qr-section" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="donor-qr-heading" className="text-lg font-bold text-slate-900">
              {t('banglaQr.title')}
            </h2>
            <p className="text-sm text-slate-600">{t('banglaQr.scanHint')}</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {data.banglaQrMethods.map((item) => (
              <BanglaQrCard key={item.paymentMethodId} item={item} />
            ))}
          </div>
        </section>
      )}
      {bkashCheckout}
      {transferForm}
    </main>
  );
}

function PledgeMatrixCard({
  pledge,
  locale,
  t,
  tPledges,
}: {
  pledge: DonorPortalPledgeDto;
  locale: 'bn' | 'en';
  t: ReturnType<typeof useTranslations<'donorPortal.portal'>>;
  tPledges: ReturnType<typeof useTranslations<'pledges'>>;
}) {
  const fundLabel = displayName({ name: pledge.fundName, nameBn: pledge.fundNameBn }, locale);
  const headLabel = displayName({ name: pledge.headName, nameBn: pledge.headNameBn }, locale);
  const subtypeLabel = pledge.subtypeName
    ? displayName({ name: pledge.subtypeName, nameBn: pledge.subtypeNameBn }, locale)
    : null;
  const freqLabel = tPledges(`frequency.${pledge.frequency}`);

  return (
    <article
      data-testid={`donor-pledge-card-${pledge.id}`}
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-slate-900">{fundLabel}</span>
            <span className="text-slate-400">·</span>
            <span className="text-sm font-medium text-slate-800">
              {headLabel}
              {subtypeLabel ? ` (${subtypeLabel})` : ''}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-600 tabular-nums">
            {t('pledges.perPeriod', {
              amount: formatTaka(pledge.amount, locale),
              freq: freqLabel,
            })}
            {' · '}
            {pledge.endPeriod
              ? t('pledges.periodRangeEnd', { start: pledge.startPeriod, end: pledge.endPeriod })
              : t('pledges.periodRange', { start: pledge.startPeriod })}
          </p>
        </div>

        <span
          className={cn(
            'inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold',
            pledgeStatusBadgeClass(pledge.status),
          )}
        >
          {tPledges(`status.${pledge.status}`)}
        </span>
      </div>

      {/* Arrears & Total Paid bar */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {pledge.arrearsCount > 0 ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 font-medium text-rose-900">
            <AlertTriangle aria-hidden="true" className="size-3.5" />
            <span>
              {t('pledges.arrearsBadge', {
                count: pledge.arrearsCount,
                amount: formatTaka(pledge.arrearsAmount, locale),
              })}
            </span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-900">
            <CheckCircle2 aria-hidden="true" className="size-3.5" />
            <span>{t('pledges.noArrears')}</span>
          </span>
        )}
        <span className="text-slate-600 tabular-nums">
          {t('pledges.totalPaid', { amount: formatTaka(pledge.totalPaid, locale) })}
        </span>
      </div>

      {/* 12-month or Yearly Matrix Grid */}
      <div
        data-testid={`donor-pledge-matrix-${pledge.id}`}
        className={cn(
          'mt-3 grid gap-2',
          pledge.frequency === 'monthly' ? 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-6' : 'grid-cols-1 sm:grid-cols-2',
        )}
      >
        {pledge.cells.map((cell) => {
          const statusLabel = tPledges(`cellStatus.${cell.status}`);
          const ariaLabel = tPledges('cellAria', {
            period: cell.longLabel,
            status: statusLabel,
            paid: formatTaka(cell.paidAmount, locale),
            due: formatTaka(cell.dueAmount, locale),
          });
          return (
            <div
              key={cell.period}
              aria-label={ariaLabel}
              data-testid={`matrix-cell-${cell.period}`}
              data-status={cell.status}
              className={cn(
                'flex flex-col justify-between rounded-xl border p-2.5 text-left',
                cellClasses(cell.status),
              )}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-xs font-semibold">{cell.shortLabel}</span>
                <CellSymbol status={cell.status} />
              </div>
              <span className="mt-1 truncate text-[11px] font-medium">{statusLabel}</span>
              {cell.status === 'partial' && (
                <span className="mt-0.5 truncate text-[11px] tabular-nums">
                  {t('pledges.paidOfDue', {
                    paid: formatTaka(cell.paidAmount, locale),
                    due: formatTaka(cell.dueAmount, locale),
                  })}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </article>
  );
}

function DonationHistoryCard({
  item,
  locale,
  t,
  tUi,
}: {
  item: DonorPortalDonationDto;
  locale: 'bn' | 'en';
  t: ReturnType<typeof useTranslations<'donorPortal.portal'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  const fundLabel = displayName({ name: item.fundName, nameBn: item.fundNameBn }, locale);
  const headLabel = displayName({ name: item.headName, nameBn: item.headNameBn }, locale);
  const subtypeLabel = item.subtypeName
    ? displayName({ name: item.subtypeName, nameBn: item.subtypeNameBn }, locale)
    : null;
  const isGoods = item.type === 'goods_receipt';

  return (
    <article
      data-testid={`donor-donation-card-${item.entryId}`}
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-slate-500">
              {formatEntryDate(item.entryDate, locale)}
            </span>
            {isGoods && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                <Package aria-hidden="true" className="size-3" />
                <span>{t('history.goodsBadge')}</span>
              </span>
            )}
            {item.isVoided && (
              <span className="inline-flex items-center rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-900">
                {t('history.voidedBadge')}
              </span>
            )}
          </div>

          <p className="mt-1 font-semibold text-slate-900">
            {fundLabel} · {headLabel}
            {subtypeLabel ? ` (${subtypeLabel})` : ''}
          </p>

          {item.goods ? (
            <p className="mt-0.5 text-sm text-slate-600">
              {item.goods.description} ·{' '}
              {t('history.quantity', {
                qty: formatQty(item.goods.quantityMilli, locale),
                unit: displayName(
                  { name: item.goods.unitName, nameBn: item.goods.unitNameBn },
                  locale,
                ),
              })}
            </p>
          ) : (
            item.paymentMethodLabel && (
              <p className="mt-0.5 text-sm text-slate-600">{item.paymentMethodLabel}</p>
            )
          )}
        </div>

        <div className="shrink-0 text-right">
          {isGoods && item.amount === 0 ? (
            <span className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
              {t('history.unvaluedBadge')}
            </span>
          ) : (
            <Money
              value={item.amount}
              locale={locale}
              kind={isGoods ? 'goods' : 'income'}
              kindLabel={isGoods ? tUi('moneyKind.goods') : tUi('moneyKind.income')}
              className={item.isVoided ? 'line-through opacity-60' : undefined}
            />
          )}
        </div>
      </div>

      {item.receiptNo && item.shareToken && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-medium text-slate-600 tabular-nums" data-testid="donor-receipt-no">
            {t('history.receiptNo', { no: item.receiptNo })}
          </span>
          <Button asChild variant="outline" className="min-h-11">
            <Link
              href={`/receipt/${item.shareToken}`}
              data-testid={`donor-receipt-link-${item.receiptNo}`}
            >
              <ReceiptText aria-hidden="true" className="size-4" />
              <span>{t('history.viewReceipt')}</span>
            </Link>
          </Button>
        </div>
      )}
    </article>
  );
}
