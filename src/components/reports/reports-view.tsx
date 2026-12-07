'use client';

import {
  ArrowLeftRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Minus,
  Package,
  Paperclip,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Money, type MoneyKind } from '@/components/ui/money';
import { EmptyState, ErrorState, SkeletonList } from '@/components/ui/states';
import { Link } from '@/i18n/navigation';
import { isEntryDate } from '@/lib/date';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import { cn } from '@/lib/utils';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import type {
  CashBookEntryDto,
  CashBookReportDto,
  CollectorReportDto,
  FundSummaryReportDto,
  GoodsRegisterReportDto,
  HeadSummaryReportDto,
  HeadSummaryRowDto,
  PledgeMatrixReportDto,
  PositionSummaryReportDto,
  ProfitAndLossReportDto,
  RangePreset,
  ReportKind,
  ReportPledgeCellStatus,
  ReportsWorkspaceDto,
  TransferRegisterReportDto,
} from '@/server/reports/reports';
import { fetchReportsAction, recordReportExportAuditAction } from '@/server/reports/reports-actions';

const RANGE_PRESETS: readonly RangePreset[] = ['today', 'month', 'year', 'custom'];

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function cashBookMoneyKind(cat: CashBookEntryDto['category']): MoneyKind {
  switch (cat) {
    case 'income':
      return 'income';
    case 'expense':
      return 'expense';
    case 'transfer':
      return 'transfer';
    case 'goods':
      return 'goods';
    default:
      return 'neutral';
  }
}

function pledgeCellClasses(status: ReportPledgeCellStatus): string {
  switch (status) {
    case 'paid':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'partial':
      return 'border-amber-300 bg-amber-50 text-amber-950';
    case 'unpaid':
      return 'border-rose-300 bg-rose-50 text-rose-900';
    case 'waived':
    case 'none':
      return 'border-slate-200 bg-slate-50 text-slate-500';
  }
}

function PledgeCellIcon({ status }: { status: ReportPledgeCellStatus }) {
  switch (status) {
    case 'paid':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <Check className="size-3" />
          <span>✓</span>
        </span>
      );
    case 'partial':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <CircleDot className="size-3" />
          <span>◐</span>
        </span>
      );
    case 'unpaid':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <X className="size-3" />
          <span>✗</span>
        </span>
      );
    case 'waived':
    case 'none':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-semibold">
          <Minus className="size-3" />
          <span>—</span>
        </span>
      );
  }
}

function transferStatusClass(status: TransferRegisterReportDto['transfers'][number]['status']): string {
  switch (status) {
    case 'posted':
      return 'border-emerald-200 bg-emerald-50 text-emerald-900';
    case 'pending_approval':
      return 'border-amber-200 bg-amber-50 text-amber-950';
    case 'rejected':
      return 'border-rose-200 bg-rose-50 text-rose-900';
    case 'cancelled':
      return 'border-slate-200 bg-slate-100 text-slate-700';
  }
}

function syncBrowserUrl(slug: string, next: {
  report: ReportKind;
  range: RangePreset;
  dateFrom: string;
  dateTo: string;
  fundId: string | null;
  year: number;
  hideReversed: boolean;
}) {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams();
  params.set('tab', next.report);
  params.set('range', next.range);
  if (next.range === 'custom') {
    params.set('from', next.dateFrom);
    params.set('to', next.dateTo);
  }
  if (next.fundId) params.set('fund', next.fundId);
  if (next.report === 'pledge') params.set('year', String(next.year));
  if (!next.hideReversed) params.set('hideReversed', '0');

  const basePath = window.location.pathname.split('?')[0] ?? `/t/${slug}/reports`;
  window.history.replaceState(null, '', `${basePath}?${params.toString()}`);
}

function triggerClientBlobDownload(blob: Blob, filename: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2_000);
}

function parseFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="?([^";\n]+)"?/i.exec(header);
  return match?.[1]?.trim() || fallback;
}

export function ReportsView({
  slug,
  locale,
  institutionName,
  logoSrc,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  institutionName?: string;
  logoSrc?: string;
  initialData: ReportsWorkspaceDto;
}) {
  const t = useTranslations('reports');
  const tUi = useTranslations('ui');
  const tErr = useTranslations('errors.ledger');

  const fundSelectId = useId();
  const fromDateId = useId();
  const toDateId = useId();
  const hideRevId = useId();

  const [data, setData] = useState<ReportsWorkspaceDto>(initialData);
  const [hideReversedUi, setHideReversedUi] = useState(initialData.filters.hideReversed);
  const [customFrom, setCustomFrom] = useState(initialData.filters.dateFrom);
  const [customTo, setCustomTo] = useState(initialData.filters.dateTo);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const numFmt = useMemo(() => new Intl.NumberFormat(locale === 'en' ? 'en-IN' : 'bn-BD'), [locale]);
  const formatNum = (n: number) => (locale === 'en' ? String(n) : numFmt.format(n));

  async function runQuery(overrides: Partial<{
    report: ReportKind;
    range: RangePreset;
    dateFrom: string;
    dateTo: string;
    fundId: string | null;
    year: number;
    hideReversed: boolean;
  }>) {
    const cur = data.filters;
    const nextReport = overrides.report ?? cur.report;
    const nextRange = overrides.range ?? cur.range;
    const nextFrom = overrides.dateFrom ?? (nextRange === 'custom' ? customFrom : cur.dateFrom);
    const nextTo = overrides.dateTo ?? (nextRange === 'custom' ? customTo : cur.dateTo);
    const nextFundId = overrides.fundId !== undefined ? overrides.fundId : cur.fundId;
    const nextYear = overrides.year ?? cur.year;
    const nextHideReversed = overrides.hideReversed ?? cur.hideReversed;

    if (nextRange === 'custom') {
      if (!isEntryDate(nextFrom) || !isEntryDate(nextTo) || nextFrom > nextTo) {
        setRangeError(t('ranges.invalidRange'));
        return;
      }
    }
    setRangeError(null);
    if (overrides.hideReversed !== undefined) {
      setHideReversedUi(overrides.hideReversed);
    }
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await fetchReportsAction(slug, {
        report: nextReport,
        range: nextRange,
        dateFrom: nextRange === 'custom' ? nextFrom : null,
        dateTo: nextRange === 'custom' ? nextTo : null,
        fundId: nextFundId,
        year: nextYear,
        hideReversed: nextHideReversed,
        locale,
      });

      if (!res.ok) {
        setErrorMsg(KNOWN_ERRORS.has(res.code) ? tErr(res.code as LedgerErrorCode) : t('common.loadError'));
        return;
      }

      setData(res.data);
      setHideReversedUi(res.data.filters.hideReversed);
      setCustomFrom(res.data.filters.dateFrom);
      setCustomTo(res.data.filters.dateTo);
      syncBrowserUrl(slug, res.data.filters);
    } catch {
      setErrorMsg(t('common.loadError'));
    } finally {
      setLoading(false);
    }
  }

  const activeFilters = data.filters;

  async function handleExportExcel() {
    if (exportingXlsx || exportingPdf) return;
    setExportFeedback(null);
    setExportingXlsx(true);
    try {
      const params = new URLSearchParams({
        slug,
        report: activeFilters.report,
        range: activeFilters.range,
        dateFrom: activeFilters.dateFrom,
        dateTo: activeFilters.dateTo,
        hideReversed: activeFilters.hideReversed ? '1' : '0',
        locale,
      });
      if (activeFilters.fundId) params.set('fundId', activeFilters.fundId);
      if (activeFilters.report === 'pledge') {
        params.set('year', String(activeFilters.year));
        params.set('pledgeAsOf', data.today);
      }

      const res = await fetch(`/api/reports/export?${params.toString()}`, { method: 'GET' });
      if (!res.ok) {
        setExportFeedback({ kind: 'err', text: t('exports.exportError') });
        return;
      }

      const blob = await res.blob();
      const fallbackName = `arqamiq-${slug}-${activeFilters.report}.xlsx`;
      const filename = parseFilenameFromDisposition(res.headers.get('content-disposition'), fallbackName);
      triggerClientBlobDownload(blob, filename);
      setExportFeedback({ kind: 'ok', text: t('exports.excelSuccess') });
    } catch {
      setExportFeedback({ kind: 'err', text: t('exports.exportError') });
    } finally {
      setExportingXlsx(false);
    }
  }

  async function handleExportPdf() {
    if (exportingPdf || exportingXlsx) return;
    setExportFeedback(null);
    setExportingPdf(true);
    try {
      const { downloadReportPdf } = await import('@/lib/pdf/report-pdf');
      await downloadReportPdf(data, {
        locale,
        institutionName: institutionName ?? slug,
        logoSrc,
        slug,
      });
      setExportFeedback({ kind: 'ok', text: t('exports.pdfSuccess') });
      void recordReportExportAuditAction(slug, {
        format: 'pdf',
        report: activeFilters.report,
        range: activeFilters.range,
        dateFrom: activeFilters.dateFrom,
        dateTo: activeFilters.dateTo,
        fundId: activeFilters.fundId,
        year: activeFilters.year,
        hideReversed: activeFilters.hideReversed,
        locale,
      }).catch(() => undefined);
    } catch {
      setExportFeedback({ kind: 'err', text: t('exports.exportError') });
    } finally {
      setExportingPdf(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 1. Report Selector Pills */}
      <div
        role="tablist"
        aria-label={t('title')}
        data-testid="reports-tablist"
        className="flex gap-2 overflow-x-auto pb-1"
      >
        {data.allowedReports.map((kind) => {
          const active = activeFilters.report === kind;
          return (
            <button
              key={kind}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`report-tab-${kind}`}
              onClick={() => void runQuery({ report: kind })}
              className={cn(
                'inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                active
                  ? 'border-brand bg-brand text-white shadow-xs'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
              )}
            >
              {t(`tabs.${kind}`)}
            </button>
          );
        })}
      </div>

      {/* 2. Filter Toolbar */}
      <section
        aria-label={t('filters.fund')}
        className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4"
      >
        {/* Range presets (non-pledge tabs) or Year switcher (pledge tab) */}
        {activeFilters.report !== 'pledge' ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('ranges.custom')}>
                {RANGE_PRESETS.map((preset) => {
                  const active = activeFilters.range === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      data-testid={`range-pill-${preset}`}
                      onClick={() => {
                        if (preset === 'custom') {
                          setData((prev) => ({
                            ...prev,
                            filters: { ...prev.filters, range: 'custom' },
                          }));
                        } else {
                          void runQuery({ range: preset });
                        }
                      }}
                      className={cn(
                        'inline-flex min-h-11 items-center rounded-xl border px-3 text-sm font-medium transition-colors active:scale-[0.98]',
                        active
                          ? 'border-brand bg-brand-soft font-semibold text-brand'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100',
                      )}
                    >
                      {t(`ranges.${preset}`)}
                    </button>
                  );
                })}
              </div>

              <span
                data-testid="active-date-range"
                className="inline-flex items-center gap-1.5 text-xs font-medium tabular-nums text-slate-600"
              >
                <Calendar aria-hidden="true" className="size-3.5 text-slate-400" />
                <span>{t('ranges.activeRange', { from: activeFilters.dateFrom, to: activeFilters.dateTo })}</span>
              </span>
            </div>

            {activeFilters.range === 'custom' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runQuery({ range: 'custom', dateFrom: customFrom, dateTo: customTo });
                }}
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:items-end"
              >
                <div className="flex flex-col gap-1">
                  <label htmlFor={fromDateId} className="text-xs font-medium text-slate-600">
                    {t('ranges.dateFrom')}
                  </label>
                  <input
                    id={fromDateId}
                    type="date"
                    data-testid="custom-date-from"
                    value={customFrom}
                    onChange={(e) => {
                      setCustomFrom(e.target.value);
                      setRangeError(null);
                    }}
                    className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={toDateId} className="text-xs font-medium text-slate-600">
                    {t('ranges.dateTo')}
                  </label>
                  <input
                    id={toDateId}
                    type="date"
                    data-testid="custom-date-to"
                    value={customTo}
                    onChange={(e) => {
                      setCustomTo(e.target.value);
                      setRangeError(null);
                    }}
                    className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  />
                </div>
                <Button type="submit" size="lg" data-testid="custom-range-apply" className="w-full">
                  {t('ranges.applyRange')}
                </Button>
                {rangeError && (
                  <p role="alert" className="text-xs font-medium text-expense sm:col-span-3">
                    {rangeError}
                  </p>
                )}
              </form>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-medium text-slate-700">{t('filters.year')}</span>
            <div className="flex items-center rounded-xl border border-slate-300 bg-white">
              <button
                type="button"
                aria-label={t('filters.prevYear')}
                data-testid="pledge-year-prev"
                onClick={() => void runQuery({ year: activeFilters.year - 1 })}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-l-xl text-slate-700 hover:bg-slate-50"
              >
                <ChevronLeft aria-hidden="true" className="size-5" />
              </button>
              <span
                data-testid="pledge-year-label"
                className="px-3 text-base font-semibold tabular-nums text-slate-900"
              >
                {formatNum(activeFilters.year)}
              </span>
              <button
                type="button"
                aria-label={t('filters.nextYear')}
                data-testid="pledge-year-next"
                onClick={() => void runQuery({ year: activeFilters.year + 1 })}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-r-xl text-slate-700 hover:bg-slate-50"
              >
                <ChevronRight aria-hidden="true" className="size-5" />
              </button>
            </div>
          </div>
        )}

        {/* Fund Filter + Hide Reversed Toggle */}
        <div className="flex flex-col gap-3 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-col gap-1 sm:max-w-xs">
            <label htmlFor={fundSelectId} className="text-xs font-medium text-slate-600">
              {t('filters.fund')}
            </label>
            <select
              id={fundSelectId}
              data-testid="report-fund-filter"
              value={activeFilters.fundId ?? ''}
              onChange={(e) => void runQuery({ fundId: e.target.value || null })}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            >
              <option value="">{t('filters.allFunds')}</option>
              {data.funds.map((f) => (
                <option key={f.id} value={f.id}>
                  {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                </option>
              ))}
            </select>
          </div>

          <label
            htmlFor={hideRevId}
            className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 self-start rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-medium text-slate-800 select-none sm:self-end"
          >
            <input
              id={hideRevId}
              type="checkbox"
              data-testid="hide-reversed-toggle"
              checked={hideReversedUi}
              onChange={(e) => void runQuery({ hideReversed: e.target.checked })}
              className="size-5 accent-brand"
            />
            <span>{t('filters.hideReversed')}</span>
          </label>
        </div>

        {/* Export Actions (Server ExcelJS & Lazy Client Bangla PDF) */}
        <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div aria-live="polite" className="min-h-5 text-xs font-medium">
            {exportFeedback && (
              <span
                data-testid="report-export-feedback"
                className={exportFeedback.kind === 'err' ? 'text-expense' : 'text-emerald-700'}
              >
                {exportFeedback.text}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={loading || exportingXlsx || exportingPdf}
              data-testid="export-excel-btn"
              onClick={() => void handleExportExcel()}
              className="min-h-11 w-full sm:w-auto"
            >
              {exportingXlsx ? (
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <FileSpreadsheet aria-hidden="true" className="size-4" />
              )}
              <span>{exportingXlsx ? t('exports.exportingExcel') : t('exports.excel')}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={loading || exportingPdf || exportingXlsx}
              data-testid="export-pdf-btn"
              onClick={() => void handleExportPdf()}
              className="min-h-11 w-full sm:w-auto"
            >
              {exportingPdf ? (
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <FileText aria-hidden="true" className="size-4" />
              )}
              <span>{exportingPdf ? t('exports.exportingPdf') : t('exports.pdf')}</span>
            </Button>
          </div>
        </div>
      </section>

      {/* 3. Report Body */}
      {loading ? (
        <SkeletonList count={4} label={tUi('loading')} />
      ) : errorMsg ? (
        <ErrorState title={errorMsg} retryLabel={tUi('retry')} onRetry={() => void runQuery({})} />
      ) : (
        <div data-testid={`report-panel-${data.payload.kind}`} className="flex flex-col gap-4">
          {data.payload.kind === 'fund' && (
            <FundSummarySection report={data.payload.data} locale={locale} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'head' && (
            <HeadSummarySection report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'cashbook' && (
            <CashBookSection slug={slug} report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'collector' && (
            <CollectorSection report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'pledge' && (
            <PledgeMatrixSection report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'goods' && (
            <GoodsRegisterSection report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'transfer' && (
            <TransferRegisterSection report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'pnl' && (
            <PnlSection report={data.payload.data} locale={locale} formatNum={formatNum} t={t} tUi={tUi} />
          )}
          {data.payload.kind === 'position' && (
            <PositionSummarySection report={data.payload.data} locale={locale} t={t} tUi={tUi} />
          )}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════ 1. FUND SUMMARY ═══════════════════════
function FundSummarySection({
  report,
  locale,
  t,
  tUi,
}: {
  report: FundSummaryReportDto;
  locale: 'bn' | 'en';
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  if (report.funds.length === 0) {
    return <EmptyState title={t('common.noData')} description={t('common.noDataDesc')} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard
          testId="fund-total-net"
          label={t('fund.netBalance')}
          value={report.totals.netBalance}
          locale={locale}
          kind={report.totals.netBalance < 0 ? 'expense' : 'neutral'}
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="fund-total-liquid"
          label={t('fund.liquid')}
          value={report.totals.liquid}
          locale={locale}
          kind={report.totals.liquid < 0 ? 'expense' : 'neutral'}
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="fund-total-income"
          label={t('fund.rangeIncome')}
          value={report.totals.rangeIncome}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="fund-total-expense"
          label={t('fund.rangeExpense')}
          value={report.totals.rangeExpense}
          locale={locale}
          kind="expense"
          kindLabel={tUi('moneyKind.expense')}
        />
      </div>

      <p className="text-xs text-slate-600">{t('fund.transfersExcludedNote')}</p>

      {/* Mobile Cards */}
      <ul data-testid="report-fund-mobile" className="flex flex-col gap-3 lg:hidden">
        {report.funds.map((f) => (
          <li
            key={f.fundId}
            data-testid={`fund-row-${f.code}`}
            className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-base font-semibold text-slate-900">
                  {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                </span>
                {f.isRestricted && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                    {t('common.restricted')}
                  </span>
                )}
              </div>
              <Money value={f.netBalance} locale={locale} kind={f.netBalance < 0 ? 'expense' : 'neutral'} />
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2 text-xs">
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.liquid')}</dt>
                <dd className="font-medium tabular-nums">{formatTaka(f.liquid, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.inventory')}</dt>
                <dd className="font-medium tabular-nums">{formatTaka(f.inventory, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.payable')}</dt>
                <dd className="font-medium tabular-nums">{formatTaka(f.payable, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.receivable')}</dt>
                <dd className="font-medium tabular-nums">{formatTaka(f.receivable, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.rangeIncome')}</dt>
                <dd className="font-medium text-income tabular-nums">{formatTaka(f.rangeIncome, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.rangeExpense')}</dt>
                <dd className="font-medium text-expense tabular-nums">{formatTaka(f.rangeExpense, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.transfersIn')}</dt>
                <dd className="font-medium text-transfer tabular-nums">{formatTaka(f.transfersIn, locale)}</dd>
              </div>
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">{t('fund.transfersOut')}</dt>
                <dd className="font-medium text-transfer tabular-nums">{formatTaka(f.transfersOut, locale)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>

      {/* Desktop Table */}
      <div data-testid="report-fund-table" className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-3 py-3">{t('filters.fund')}</th>
              <th className="px-3 py-3 text-right">{t('fund.liquid')}</th>
              <th className="px-3 py-3 text-right">{t('fund.inventory')}</th>
              <th className="px-3 py-3 text-right">{t('fund.payable')}</th>
              <th className="px-3 py-3 text-right">{t('fund.receivable')}</th>
              <th className="px-3 py-3 text-right">{t('fund.netBalance')}</th>
              <th className="px-3 py-3 text-right">{t('fund.rangeIncome')}</th>
              <th className="px-3 py-3 text-right">{t('fund.rangeExpense')}</th>
              <th className="px-3 py-3 text-right">{t('fund.transfersIn')}</th>
              <th className="px-3 py-3 text-right">{t('fund.transfersOut')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {report.funds.map((f) => (
              <tr key={f.fundId} data-testid={`fund-table-row-${f.code}`} className="hover:bg-slate-50/60">
                <td className="px-3 py-3 font-medium text-slate-900">
                  {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                </td>
                <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.liquid, locale)}</td>
                <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.inventory, locale)}</td>
                <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.payable, locale)}</td>
                <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.receivable, locale)}</td>
                <td className="px-3 py-3 text-right font-semibold tabular-nums">{formatTaka(f.netBalance, locale)}</td>
                <td className="px-3 py-3 text-right text-income tabular-nums">{formatTaka(f.rangeIncome, locale)}</td>
                <td className="px-3 py-3 text-right text-expense tabular-nums">{formatTaka(f.rangeExpense, locale)}</td>
                <td className="px-3 py-3 text-right text-transfer tabular-nums">{formatTaka(f.transfersIn, locale)}</td>
                <td className="px-3 py-3 text-right text-transfer tabular-nums">{formatTaka(f.transfersOut, locale)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-900">
            <tr>
              <td className="px-3 py-3">{t('common.total')}</td>
              <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.totals.liquid, locale)}</td>
              <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.totals.inventory, locale)}</td>
              <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.totals.payable, locale)}</td>
              <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.totals.receivable, locale)}</td>
              <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.totals.netBalance, locale)}</td>
              <td className="px-3 py-3 text-right text-income tabular-nums">{formatTaka(report.totals.rangeIncome, locale)}</td>
              <td className="px-3 py-3 text-right text-expense tabular-nums">{formatTaka(report.totals.rangeExpense, locale)}</td>
              <td className="px-3 py-3 text-right text-transfer tabular-nums">{formatTaka(report.totals.transfersIn, locale)}</td>
              <td className="px-3 py-3 text-right text-transfer tabular-nums">{formatTaka(report.totals.transfersOut, locale)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// ═══════════════════════ 2. HEAD SUMMARY ═══════════════════════
function HeadSummarySection({
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  report: HeadSummaryReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  const renderList = (rows: HeadSummaryRowDto[], kind: 'income' | 'expense', emptyLabel: string) => {
    if (rows.length === 0) {
      return <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">{emptyLabel}</p>;
    }
    return (
      <ul className="flex flex-col gap-2.5">
        {rows.map((h) => (
          <li key={h.headId} data-testid={`head-row-${h.code}`} className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-semibold text-slate-900">
                  {displayName({ name: h.name, nameBn: h.nameBn }, locale)}
                </span>
                {h.isSystem && (
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                    {t('common.systemHead')}
                  </span>
                )}
                <span className="text-xs text-slate-500 tabular-nums">
                  ({t('common.entriesCount', { count: formatNum(h.entryCount) })})
                </span>
              </div>
              <Money value={h.totalAmount} locale={locale} kind={kind} kindLabel={tUi(`moneyKind.${kind}`)} />
            </div>

            {h.subtypes.length > 0 && (
              <ul className="mt-2.5 flex flex-col gap-1.5 border-t border-slate-100 pt-2.5 pl-3">
                {h.subtypes.map((s) => (
                  <li
                    key={s.subtypeId ?? '__none__'}
                    className="flex items-center justify-between gap-2 text-sm text-slate-700"
                  >
                    <span className="min-w-0 truncate">
                      {s.name
                        ? displayName({ name: s.name, nameBn: s.nameBn }, locale)
                        : t('common.unclassified')}
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">{formatTaka(s.amount, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SummaryCard
          testId="head-total-income"
          label={t('head.totalIncome')}
          value={report.totalIncome}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="head-total-expense"
          label={t('head.totalExpense')}
          value={report.totalExpense}
          locale={locale}
          kind="expense"
          kindLabel={tUi('moneyKind.expense')}
        />
        <SummaryCard
          testId="head-net-surplus"
          label={t('head.netSurplus')}
          value={report.netSurplus}
          locale={locale}
          kind={report.netSurplus < 0 ? 'expense' : 'income'}
          kindLabel={tUi('moneyKind.neutral')}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>{t('head.reconciledNote')}</span>
        {report.hiddenPairsCount > 0 && (
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
            {t('common.hiddenPairsNote', { count: formatNum(report.hiddenPairsCount) })}
          </span>
        )}
      </div>

      <section data-testid="report-head-income-section" className="flex flex-col gap-2.5">
        <h2 className="text-base font-semibold text-slate-900">{t('head.incomeSection')}</h2>
        {renderList(report.incomeHeads, 'income', t('head.emptyIncome'))}
      </section>

      <section data-testid="report-head-expense-section" className="flex flex-col gap-2.5">
        <h2 className="text-base font-semibold text-slate-900">{t('head.expenseSection')}</h2>
        {renderList(report.expenseHeads, 'expense', t('head.emptyExpense'))}
      </section>
    </div>
  );
}

// ═══════════════════════ 3. DAILY CASH BOOK ═══════════════════════
function CashBookSection({
  slug,
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  slug: string;
  report: CashBookReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  const describeEntry = (e: CashBookEntryDto) => {
    if (e.type === 'transfer') {
      const from = e.fundName ? displayName({ name: e.fundName, nameBn: e.fundNameBn }, locale) : '—';
      const to = e.toFundName ? displayName({ name: e.toFundName, nameBn: e.toFundNameBn }, locale) : '—';
      return t('transfer.fromTo', { from, to });
    }
    if (e.goodsDescription) {
      return e.goodsDescription;
    }
    const head = e.headName ? displayName({ name: e.headName, nameBn: e.headNameBn }, locale) : t(`cashbook.types.${e.type}`);
    const sub = e.subtypeName ? displayName({ name: e.subtypeName, nameBn: e.subtypeNameBn }, locale) : null;
    return sub ? `${head} · ${sub}` : head;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard
          testId="cashbook-total-income"
          label={t('cashbook.totalIncome')}
          value={report.summary.totalIncome}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="cashbook-total-expense"
          label={t('cashbook.totalExpense')}
          value={report.summary.totalExpense}
          locale={locale}
          kind="expense"
          kindLabel={tUi('moneyKind.expense')}
        />
        <SummaryCard
          testId="cashbook-liquid-in"
          label={t('cashbook.liquidIn')}
          value={report.summary.liquidInflow}
          locale={locale}
          kind="neutral"
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="cashbook-liquid-out"
          label={t('cashbook.liquidOut')}
          value={report.summary.liquidOutflow}
          locale={locale}
          kind="neutral"
          kindLabel={tUi('moneyKind.neutral')}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <span>{t('common.entriesCount', { count: formatNum(report.summary.entryCount) })}</span>
        {report.summary.hiddenPairsCount > 0 && (
          <span data-testid="cashbook-hidden-note" className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
            {t('common.hiddenPairsNote', { count: formatNum(report.summary.hiddenPairsCount) })}
          </span>
        )}
      </div>

      {report.entries.length === 0 ? (
        <EmptyState title={t('common.noData')} description={t('common.noDataDesc')} />
      ) : (
        <>
          <ul data-testid="report-cashbook-list" className="flex flex-col gap-2.5 lg:hidden">
            {report.entries.map((e) => {
              const kind = cashBookMoneyKind(e.category);
              const fundLabel = e.fundName ? displayName({ name: e.fundName, nameBn: e.fundNameBn }, locale) : '—';
              const qtyText =
                e.goodsQuantityMilli !== null && e.goodsUnitName
                  ? t('cashbook.quantityLabel', {
                      qty: formatQuantity(e.goodsQuantityMilli, locale),
                      unit: displayName({ name: e.goodsUnitName, nameBn: e.goodsUnitNameBn }, locale),
                    })
                  : null;
              return (
                <li
                  key={e.id}
                  data-testid={`cashbook-row-${e.id}`}
                  className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-900">{describeEntry(e)}</p>
                      <p className="text-xs text-slate-600 tabular-nums">
                        {e.entryDate} · {fundLabel}
                        {e.paymentMethodLabel ? ` · ${e.paymentMethodLabel}` : ''}
                      </p>
                    </div>
                    {e.isUnvaluedMemo ? (
                      <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
                        {t('cashbook.unvaluedMemoBadge')}
                      </span>
                    ) : (
                      <Money value={e.amount} locale={locale} kind={kind} kindLabel={tUi(`moneyKind.${kind}`)} />
                    )}
                  </div>
                  {(qtyText || e.donorName || e.payerName || e.memo || e.reversalReason) && (
                    <p className="text-xs text-slate-600">
                      {[qtyText, e.donorName ?? e.payerName, e.reversalReason ?? e.memo].filter(Boolean).join(' · ')}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                      {t(`cashbook.types.${e.type}`)}
                    </span>
                    {!e.countsInIncomeExpense && !e.isUnvaluedMemo && (
                      <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-transfer">
                        {t('cashbook.excludedBadge')}
                      </span>
                    )}
                    {e.isReversed && (
                      <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-expense">
                        {t('cashbook.reversedBadge')}
                      </span>
                    )}
                    {e.receiptId && (
                      <Link
                        href={`/t/${slug}/receipts/${e.receiptId}`}
                        className="ml-auto text-xs font-medium text-brand underline underline-offset-4"
                      >
                        {e.receiptNo ?? tUi('receipt')}
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <div data-testid="report-cashbook-table" className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-3">{t('cashbook.columns.date')}</th>
                  <th className="px-3 py-3">{t('cashbook.columns.type')}</th>
                  <th className="px-3 py-3">{t('cashbook.columns.details')}</th>
                  <th className="px-3 py-3">{t('cashbook.columns.fund')}</th>
                  <th className="px-3 py-3">{t('cashbook.columns.method')}</th>
                  <th className="px-3 py-3 text-right">{t('cashbook.columns.amount')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.entries.map((e) => {
                  const kind = cashBookMoneyKind(e.category);
                  const qtyText =
                    e.goodsQuantityMilli !== null && e.goodsUnitName
                      ? t('cashbook.quantityLabel', {
                          qty: formatQuantity(e.goodsQuantityMilli, locale),
                          unit: displayName({ name: e.goodsUnitName, nameBn: e.goodsUnitNameBn }, locale),
                        })
                      : null;
                  return (
                    <tr key={e.id} data-testid={`cashbook-table-row-${e.id}`} className="hover:bg-slate-50/60">
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums text-slate-700">{e.entryDate}</td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                            {t(`cashbook.types.${e.type}`)}
                          </span>
                          {!e.countsInIncomeExpense && !e.isUnvaluedMemo && (
                            <span className="rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-transfer">
                              {t('cashbook.excludedBadge')}
                            </span>
                          )}
                          {e.isReversed && (
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-expense">
                              {t('cashbook.reversedBadge')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-medium text-slate-900">{describeEntry(e)}</p>
                        {(qtyText || e.donorName || e.payerName || e.reversalReason || e.memo) && (
                          <p className="text-xs text-slate-500">
                            {[qtyText, e.donorName ?? e.payerName, e.reversalReason ?? e.memo].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {e.fundName ? displayName({ name: e.fundName, nameBn: e.fundNameBn }, locale) : '—'}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {e.paymentMethodLabel ?? (e.receiptNo ?? '—')}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {e.isUnvaluedMemo ? (
                          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900">
                            {t('cashbook.unvaluedMemoBadge')}
                          </span>
                        ) : (
                          <Money value={e.amount} locale={locale} kind={kind} kindLabel={tUi(`moneyKind.${kind}`)} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ═══════════════════════ 4. COLLECTOR REPORT ═══════════════════════
function CollectorSection({
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  report: CollectorReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard
          testId="collector-grand-total"
          label={t('collector.totalCollected')}
          value={report.totals.totalAmount}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="collector-cash-income"
          label={t('collector.cashIncome')}
          value={report.totals.cashIncomeAmount}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="collector-valued-goods"
          label={t('collector.valuedGoods')}
          value={report.totals.valuedGoodsAmount}
          locale={locale}
          kind="goods"
          kindLabel={tUi('moneyKind.goods')}
        />
        <div className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3.5">
          <span className="text-xs font-medium text-slate-600">{t('collector.unvaluedMemos')}</span>
          <span className="text-lg font-semibold tabular-nums text-slate-900">
            {formatNum(report.totals.unvaluedGoodsCount)}
          </span>
        </div>
      </div>

      {report.collectors.length === 0 ? (
        <EmptyState title={t('collector.empty')} description={t('common.noDataDesc')} />
      ) : (
        <ul data-testid="report-collector-list" className="flex flex-col gap-3">
          {report.collectors.map((c) => (
            <li
              key={c.userId}
              data-testid={`collector-row-${c.userId}`}
              className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-base font-semibold text-slate-900">{c.name}</p>
                  <p className="text-xs text-slate-600">
                    {t(`collector.roles.${c.role}` as 'collector.roles.collector')} · {t('common.entriesCount', { count: formatNum(c.entryCount) })}
                  </p>
                </div>
                <Money value={c.totalAmount} locale={locale} kind="income" kindLabel={tUi('moneyKind.income')} />
              </div>

              {c.byPaymentMethod.length > 0 && (
                <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-2">
                  {c.byPaymentMethod.map((pm) => (
                    <span
                      key={pm.paymentMethodId ?? pm.paymentMethodType}
                      className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-800 tabular-nums"
                    >
                      <span>{pm.paymentMethodType === 'goods' ? t('collector.goodsMethodLabel') : pm.label}:</span>
                      <span className="font-semibold">{formatTaka(pm.amount, locale)}</span>
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ═══════════════════════ 5. PLEDGE MATRIX ═══════════════════════
function PledgeMatrixSection({
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  report: PledgeMatrixReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  const monthByPeriod = useMemo(
    () => new Map(report.monthLabels.map((m) => [m.period, m])),
    [report.monthLabels],
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3.5">
          <span className="text-xs font-medium text-slate-600">{t('pledge.totalPledges')}</span>
          <span className="text-lg font-semibold tabular-nums text-slate-900">
            {formatNum(report.summary.totalPledges)}
          </span>
        </div>
        <SummaryCard
          testId="pledge-total-due"
          label={t('pledge.totalDue')}
          value={report.summary.totalDue}
          locale={locale}
          kind="neutral"
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="pledge-total-paid"
          label={t('pledge.totalPaid')}
          value={report.summary.totalPaid}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="pledge-total-arrears"
          label={t('pledge.totalArrears')}
          value={report.summary.totalArrears}
          locale={locale}
          kind={report.summary.totalArrears > 0 ? 'expense' : 'neutral'}
          kindLabel={tUi('moneyKind.expense')}
        />
      </div>

      <p className="text-xs font-medium text-slate-600">{t('pledge.legend')}</p>

      {report.pledges.length === 0 ? (
        <EmptyState title={t('pledge.empty')} />
      ) : (
        <ul data-testid="report-pledge-list" className="flex flex-col gap-3">
          {report.pledges.map((pl) => {
            const donorName = displayName({ name: pl.donorName, nameBn: pl.donorNameBn }, locale);
            const fundName = displayName({ name: pl.fundName, nameBn: pl.fundNameBn }, locale);
            const headName = displayName({ name: pl.headName, nameBn: pl.headNameBn }, locale);
            return (
              <li
                key={pl.pledgeId}
                data-testid={`report-pledge-row-${pl.pledgeId}`}
                className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-slate-900">{donorName}</span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 tabular-nums">
                        {pl.donorCode}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {t(`pledge.status.${pl.status}`)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {fundName} · {headName} · {t(`pledge.frequency.${pl.frequency}`)} ({formatTaka(pl.amount, locale)})
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-3 text-xs tabular-nums">
                    <span>
                      {t('pledge.dueLabel')}: <strong>{formatTaka(pl.yearDueAmount, locale)}</strong>
                    </span>
                    <span className="text-income">
                      {t('pledge.paidLabel')}: <strong>{formatTaka(pl.yearPaidAmount, locale)}</strong>
                    </span>
                    <span className={pl.yearArrearsAmount > 0 ? 'text-expense' : 'text-slate-600'}>
                      {t('pledge.arrearsLabel')}: <strong>{formatTaka(pl.yearArrearsAmount, locale)}</strong>
                    </span>
                  </div>
                </div>

                <div
                  className={cn(
                    pl.frequency === 'monthly'
                      ? 'grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12'
                      : 'flex flex-wrap gap-2',
                  )}
                >
                  {pl.cells.map((cell) => {
                    const mInfo = monthByPeriod.get(cell.period);
                    const shortLabel = mInfo?.shortLabel ?? cell.period;
                    const longLabel = mInfo ? `${mInfo.longLabel} ${formatNum(report.year)}` : cell.period;
                    const statusLabel = t(`pledge.cellStatus.${cell.status}`);
                    const ariaText = t('pledge.cellAria', {
                      period: longLabel,
                      status: statusLabel,
                      paid: formatTaka(cell.paidAmount, locale),
                      due: formatTaka(cell.dueAmount, locale),
                    });

                    return (
                      <div
                        key={cell.period}
                        data-testid={`report-pledge-cell-${pl.pledgeId}-${cell.period}`}
                        data-status={cell.status}
                        aria-label={ariaText}
                        title={ariaText}
                        className={cn(
                          'flex flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 text-center',
                          pledgeCellClasses(cell.status),
                        )}
                      >
                        <span className="text-[11px] font-medium leading-tight">{shortLabel}</span>
                        <div className="mt-0.5 text-xs leading-none">
                          <PledgeCellIcon status={cell.status} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ═══════════════════════ 6. GOODS REGISTER ═══════════════════════
function GoodsRegisterSection({
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  report: GoodsRegisterReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  return (
    <section data-testid="report-goods-section" className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Package aria-hidden="true" className="size-5 text-goods" />
        <h2 className="text-base font-semibold text-slate-900">{t('goods.sectionTitle')}</h2>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3.5">
          <span className="text-xs font-medium text-slate-600">{t('goods.totalItems')}</span>
          <span className="text-lg font-semibold tabular-nums text-slate-900">
            {formatNum(report.summary.totalItemsCount)}
          </span>
          <span className="text-xs text-slate-500">
            {t('goods.valuedCount')}: {formatNum(report.summary.valuedItemsCount)} · {t('goods.unvaluedCount')}:{' '}
            {formatNum(report.summary.unvaluedMemoCount)}
          </span>
        </div>
        <SummaryCard
          testId="goods-remaining-book"
          label={t('goods.remainingBookValue')}
          value={report.summary.totalRemainingBookValue}
          locale={locale}
          kind="goods"
          kindLabel={tUi('moneyKind.goods')}
        />
        <SummaryCard
          testId="goods-disposals-out"
          label={t('goods.disposalsOut')}
          value={report.summary.totalDisposalsBookValueOut}
          locale={locale}
          kind="expense"
          kindLabel={tUi('moneyKind.expense')}
        />
        <SummaryCard
          testId="goods-sale-proceeds"
          label={t('goods.saleProceeds')}
          value={report.summary.totalSaleProceeds}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
      </div>

      {report.items.length === 0 ? (
        <EmptyState title={t('goods.empty')} description={t('common.noDataDesc')} />
      ) : (
        <ul data-testid="report-goods-list" className="flex flex-col gap-3">
          {report.items.map((it) => {
            const unitLabel = displayName({ name: it.unitName, nameBn: it.unitNameBn }, locale);
            const fundLabel = displayName({ name: it.fundName, nameBn: it.fundNameBn }, locale);
            const donorLabel = it.donorName
              ? displayName({ name: it.donorName, nameBn: it.donorNameBn }, locale)
              : it.payerName;

            return (
              <li
                key={it.id}
                data-testid={`report-goods-row-${it.id}`}
                className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-slate-900">{it.description}</span>
                      <span
                        data-testid={`goods-badge-${it.id}`}
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-xs font-semibold',
                          it.isValued
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                            : 'border-amber-300 bg-amber-50 text-amber-900',
                        )}
                      >
                        {it.isValued ? t('goods.valuedBadge') : t('goods.unvaluedBadge')}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {t(`goods.status.${it.status}`)}
                      </span>
                      {it.isReversed && (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-expense">
                          {t('goods.reversedBadge')}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                      {fundLabel} · {it.receiptDate}
                      {donorLabel ? ` · ${t('goods.donor')}: ${donorLabel}` : ''}
                      {it.receiptNo ? ` · ${it.receiptNo}` : ''}
                    </p>
                  </div>

                  {it.isValued && (
                    <Money
                      value={it.remainingBookValue}
                      locale={locale}
                      kind="goods"
                      kindLabel={tUi('moneyKind.goods')}
                    />
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-slate-100 pt-2 text-xs sm:grid-cols-4">
                  <div>
                    <dt className="text-slate-500">{t('goods.initialQty')}</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">
                      {formatQuantity(it.quantityMilli, locale)} {unitLabel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('goods.remainingQty')}</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">
                      {formatQuantity(it.remainingMilli, locale)} {unitLabel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('goods.estimatedValue')}</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">
                      {it.estimatedValue !== null ? formatTaka(it.estimatedValue, locale) : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('goods.remainingBookValue')}</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">
                      {formatTaka(it.remainingBookValue, locale)}
                    </dd>
                  </div>
                </dl>

                {it.movementsInRange.length > 0 && (
                  <div className="border-t border-slate-100 pt-2">
                    <p className="mb-1 text-xs font-medium text-slate-600">{t('goods.disposalsTitle')}</p>
                    <ul className="flex flex-col gap-1">
                      {it.movementsInRange.map((m) => (
                        <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                          <span className="tabular-nums">
                            {m.date} · {t(`goods.movementType.${m.type}`)} · {formatQuantity(m.quantityMilli, locale)} {unitLabel}
                          </span>
                          <span className="tabular-nums font-medium">
                            {m.type === 'sell'
                              ? formatTaka(m.proceeds, locale)
                              : m.bookValueOut > 0
                                ? formatTaka(m.bookValueOut, locale)
                                : '—'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ═══════════════════════ 7. TRANSFER REGISTER ═══════════════════════
function TransferRegisterSection({
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  report: TransferRegisterReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3.5">
          <span className="text-xs font-medium text-slate-600">{t('transfer.totalTransfers')}</span>
          <span className="text-lg font-semibold tabular-nums text-slate-900">
            {formatNum(report.summary.totalCount)}
          </span>
        </div>
        <SummaryCard
          testId="transfer-posted-amount"
          label={t('transfer.postedAmount')}
          value={report.summary.postedAmount}
          locale={locale}
          kind="transfer"
          kindLabel={tUi('moneyKind.transfer')}
        />
        <SummaryCard
          testId="transfer-pending-amount"
          label={`${t('transfer.pendingAmount')} (${formatNum(report.summary.pendingCount)})`}
          value={report.summary.pendingAmount}
          locale={locale}
          kind="neutral"
          kindLabel={tUi('moneyKind.neutral')}
        />
      </div>

      {report.transfers.length === 0 ? (
        <EmptyState title={t('transfer.empty')} description={t('common.noDataDesc')} />
      ) : (
        <ul data-testid="report-transfer-list" className="flex flex-col gap-3">
          {report.transfers.map((tr) => {
            const fromLabel = displayName({ name: tr.fromFundName, nameBn: tr.fromFundNameBn }, locale);
            const toLabel = displayName({ name: tr.toFundName, nameBn: tr.toFundNameBn }, locale);
            return (
              <li
                key={tr.id}
                data-testid={`report-transfer-row-${tr.id}`}
                className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-base font-semibold text-slate-900">
                      <ArrowLeftRight aria-hidden="true" className="size-4 shrink-0 text-transfer" />
                      <span className="truncate">{t('transfer.fromTo', { from: fromLabel, to: toLabel })}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                      {tr.transferDate} · {tr.fromAccountLabel} → {tr.toAccountLabel}
                    </p>
                  </div>
                  <Money value={tr.amount} locale={locale} kind="transfer" kindLabel={tUi('moneyKind.transfer')} />
                </div>

                <p className="text-sm text-slate-700">
                  <span className="font-medium text-slate-600">{t('transfer.reason')}: </span>
                  {tr.reason}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className={cn('rounded-full border px-2.5 py-0.5 font-semibold', transferStatusClass(tr.status))}>
                    {t(`transfer.status.${tr.status}`)}
                  </span>
                  {tr.approvalMode && (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
                      {t(`transfer.approvalMode.${tr.approvalMode}`)}
                    </span>
                  )}
                  {tr.hasTamleekNote && (
                    <span
                      data-testid={`transfer-tamleek-badge-${tr.id}`}
                      className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-900"
                    >
                      <FileCheck2 aria-hidden="true" className="size-3.5" />
                      <span>{t('transfer.tamleekPresent')}</span>
                    </span>
                  )}
                  {tr.fromFundRestricted && !tr.hasTamleekNote && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900">
                      <ShieldAlert aria-hidden="true" className="size-3.5" />
                      <span>{t('common.restricted')}</span>
                    </span>
                  )}
                  {tr.hasTamleekAttachment && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
                      <Paperclip aria-hidden="true" className="size-3.5" />
                      <span>{t('transfer.tamleekAttachment')}</span>
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-500">
                  {t('transfer.requester')}: {tr.requesterName}
                  {tr.approverName ? ` · ${t('transfer.approver')}: ${tr.approverName}` : ''}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SummaryCard({
  testId,
  label,
  value,
  locale,
  kind,
  kindLabel,
}: {
  testId: string;
  label: string;
  value: number;
  locale: 'bn' | 'en';
  kind: MoneyKind;
  kindLabel: string;
}) {
  return (
    <div data-testid={testId} className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3.5">
      <span className="text-xs font-medium text-slate-600">{label}</span>
      <Money value={value} locale={locale} kind={kind} kindLabel={kindLabel} showSign={false} className="text-base sm:text-lg" />
    </div>
  );
}

// ═══════════════════════ 8. PROFIT & LOSS (SURPLUS / DEFICIT) ═══════════════════════
function PnlSection({
  report,
  locale,
  formatNum,
  t,
  tUi,
}: {
  report: ProfitAndLossReportDto;
  locale: 'bn' | 'en';
  formatNum: (n: number) => string;
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  const isDeficit = report.netSurplusOrDeficit < 0;
  const netLabel = isDeficit ? t('pnl.netDeficit') : t('pnl.netSurplus');

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SummaryCard
          testId="pnl-total-income"
          label={t('pnl.totalIncome')}
          value={report.totalIncome}
          locale={locale}
          kind="income"
          kindLabel={tUi('moneyKind.income')}
        />
        <SummaryCard
          testId="pnl-total-expense"
          label={t('pnl.totalExpense')}
          value={report.totalExpense}
          locale={locale}
          kind="expense"
          kindLabel={tUi('moneyKind.expense')}
        />
        <SummaryCard
          testId="pnl-net-surplus"
          label={netLabel}
          value={report.netSurplusOrDeficit}
          locale={locale}
          kind={isDeficit ? 'expense' : 'income'}
          kindLabel={tUi('moneyKind.neutral')}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>{t('pnl.excludedNote')}</span>
        {report.hiddenPairsCount > 0 && (
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
            {t('common.hiddenPairsNote', { count: formatNum(report.hiddenPairsCount) })}
          </span>
        )}
      </div>

      {/* Per-fund P&L Breakdown */}
      {report.byFund.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-base font-semibold text-slate-900">{t('pnl.byFundTitle')}</h2>

          <ul data-testid="report-pnl-fund-mobile" className="flex flex-col gap-2.5 lg:hidden">
            {report.byFund.map((f) => (
              <li
                key={f.fundId}
                data-testid={`pnl-fund-row-${f.code}`}
                className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-slate-900">
                    {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                  </span>
                  <Money
                    value={f.netSurplusOrDeficit}
                    locale={locale}
                    kind={f.netSurplusOrDeficit < 0 ? 'expense' : 'income'}
                    kindLabel={tUi('moneyKind.neutral')}
                  />
                </div>
                <dl className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-2 text-xs">
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('pnl.columns.income')}</dt>
                    <dd className="font-medium text-income tabular-nums">{formatTaka(f.income, locale)}</dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('pnl.columns.expense')}</dt>
                    <dd className="font-medium text-expense tabular-nums">{formatTaka(f.expense, locale)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>

          <div
            data-testid="report-pnl-fund-table"
            className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block"
          >
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">{t('pnl.columns.fund')}</th>
                  <th className="px-4 py-3 text-right">{t('pnl.columns.income')}</th>
                  <th className="px-4 py-3 text-right">{t('pnl.columns.expense')}</th>
                  <th className="px-4 py-3 text-right">{t('pnl.columns.net')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.byFund.map((f) => (
                  <tr key={f.fundId} data-testid={`pnl-fund-table-row-${f.code}`} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                    </td>
                    <td className="px-4 py-3 text-right text-income tabular-nums">{formatTaka(f.income, locale)}</td>
                    <td className="px-4 py-3 text-right text-expense tabular-nums">{formatTaka(f.expense, locale)}</td>
                    <td
                      className={cn(
                        'px-4 py-3 text-right font-semibold tabular-nums',
                        f.netSurplusOrDeficit < 0 ? 'text-expense' : 'text-income',
                      )}
                    >
                      {formatTaka(f.netSurplusOrDeficit, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-900">
                <tr>
                  <td className="px-4 py-3">{t('common.total')}</td>
                  <td className="px-4 py-3 text-right text-income tabular-nums">
                    {formatTaka(report.totalIncome, locale)}
                  </td>
                  <td className="px-4 py-3 text-right text-expense tabular-nums">
                    {formatTaka(report.totalExpense, locale)}
                  </td>
                  <td
                    className={cn(
                      'px-4 py-3 text-right tabular-nums',
                      isDeficit ? 'text-expense' : 'text-income',
                    )}
                  >
                    {formatTaka(report.netSurplusOrDeficit, locale)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {/* Itemized Income & Expense Heads */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section data-testid="report-pnl-income-heads" className="flex flex-col gap-2.5">
          <h2 className="text-base font-semibold text-slate-900">{t('pnl.incomeHeadsTitle')}</h2>
          {report.incomeHeads.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
              {t('pnl.emptyIncome')}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {report.incomeHeads.map((h) => (
                <li
                  key={h.headId}
                  data-testid={`pnl-income-head-${h.code}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">
                      {displayName({ name: h.name, nameBn: h.nameBn }, locale)}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {t('common.entriesCount', { count: formatNum(h.entryCount) })}
                    </p>
                  </div>
                  <Money value={h.totalAmount} locale={locale} kind="income" kindLabel={tUi('moneyKind.income')} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section data-testid="report-pnl-expense-heads" className="flex flex-col gap-2.5">
          <h2 className="text-base font-semibold text-slate-900">{t('pnl.expenseHeadsTitle')}</h2>
          {report.expenseHeads.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
              {t('pnl.emptyExpense')}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {report.expenseHeads.map((h) => (
                <li
                  key={h.headId}
                  data-testid={`pnl-expense-head-${h.code}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">
                      {displayName({ name: h.name, nameBn: h.nameBn }, locale)}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {t('common.entriesCount', { count: formatNum(h.entryCount) })}
                    </p>
                  </div>
                  <Money value={h.totalAmount} locale={locale} kind="expense" kindLabel={tUi('moneyKind.expense')} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

// ═══════════════════════ 9. BALANCE POSITION (BALANCE SHEET) ═══════════════════════
function PositionSummarySection({
  report,
  locale,
  t,
  tUi,
}: {
  report: PositionSummaryReportDto;
  locale: 'bn' | 'en';
  t: ReturnType<typeof useTranslations<'reports'>>;
  tUi: ReturnType<typeof useTranslations<'ui'>>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard
          testId="position-net-worth"
          label={t('position.netWorth')}
          value={report.netWorth}
          locale={locale}
          kind={report.netWorth < 0 ? 'expense' : 'neutral'}
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="position-liquid-total"
          label={t('position.liquidTotal')}
          value={report.liquidTotal}
          locale={locale}
          kind={report.liquidTotal < 0 ? 'expense' : 'neutral'}
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="position-receivable"
          label={t('position.receivable')}
          value={report.receivable}
          locale={locale}
          kind="neutral"
          kindLabel={tUi('moneyKind.neutral')}
        />
        <SummaryCard
          testId="position-payable"
          label={t('position.payable')}
          value={report.payable}
          locale={locale}
          kind={report.payable > 0 ? 'expense' : 'neutral'}
          kindLabel={tUi('moneyKind.neutral')}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>{t('position.asOfNote')}</span>
        {report.isBalanced && (
          <span
            data-testid="position-reconciled-badge"
            className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-900"
          >
            <Check aria-hidden="true" className="size-3.5" />
            <span>{t('position.reconciledBadge')}</span>
          </span>
        )}
      </div>

      {/* Assets & Liabilities vs Equity Reconciliation */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section
          data-testid="position-assets-card"
          className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
        >
          <h2 className="text-base font-semibold text-slate-900">{t('position.assetsTitle')}</h2>
          <dl className="flex flex-col gap-2 text-sm">
            <PositionLine label={t('position.cash')} value={report.cash} locale={locale} />
            <PositionLine label={t('position.bank')} value={report.bank} locale={locale} />
            <PositionLine label={t('position.mobile')} value={report.mobile} locale={locale} />
            <PositionLine label={t('position.liquidTotal')} value={report.liquidTotal} locale={locale} emphasize />
            <PositionLine label={t('position.inventory')} value={report.inventory} locale={locale} />
            <PositionLine label={t('position.receivable')} value={report.receivable} locale={locale} />
            <PositionLine label={t('position.totalAssets')} value={report.totalAssets} locale={locale} emphasize />
            <PositionLine label={t('position.payable')} value={report.payable} locale={locale} negativeTone />
            <div className="flex items-center justify-between gap-2 border-t-2 border-slate-200 pt-2 font-semibold text-slate-900">
              <dt>{t('position.netWorth')}</dt>
              <dd className="tabular-nums">{formatTaka(report.netWorth, locale)}</dd>
            </div>
          </dl>
        </section>

        <section
          data-testid="position-equity-card"
          className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
        >
          <h2 className="text-base font-semibold text-slate-900">{t('position.equityTitle')}</h2>
          <dl className="flex flex-col gap-2 text-sm">
            <PositionLine label={t('position.equityOpening')} value={report.equityOpening} locale={locale} />
            <PositionLine label={t('position.cumulativeIncome')} value={report.cumulativeIncome} locale={locale} />
            <PositionLine label={t('position.cumulativeExpense')} value={report.cumulativeExpense} locale={locale} negativeTone />
            <PositionLine label={t('position.cumulativeSurplus')} value={report.cumulativeSurplus} locale={locale} emphasize />
            {report.equityInterfund !== 0 && (
              <PositionLine label={t('position.equityInterfund')} value={report.equityInterfund} locale={locale} />
            )}
            <div className="flex items-center justify-between gap-2 border-t-2 border-slate-200 pt-2 font-semibold text-slate-900">
              <dt>{t('position.totalEquity')}</dt>
              <dd className="tabular-nums">{formatTaka(report.totalEquity, locale)}</dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Position by Fund */}
      {report.byFund.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-base font-semibold text-slate-900">{t('position.byFundTitle')}</h2>

          <ul data-testid="report-position-fund-mobile" className="flex flex-col gap-2.5 lg:hidden">
            {report.byFund.map((f) => (
              <li
                key={f.fundId}
                data-testid={`position-fund-row-${f.code}`}
                className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-slate-900">
                    {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                  </span>
                  <Money
                    value={f.netWorth}
                    locale={locale}
                    kind={f.netWorth < 0 ? 'expense' : 'neutral'}
                    kindLabel={tUi('moneyKind.neutral')}
                  />
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2 text-xs">
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('position.columns.cash')}</dt>
                    <dd className="font-medium tabular-nums">{formatTaka(f.cash, locale)}</dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('position.columns.bank')}</dt>
                    <dd className="font-medium tabular-nums">{formatTaka(f.bank, locale)}</dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('position.columns.mobile')}</dt>
                    <dd className="font-medium tabular-nums">{formatTaka(f.mobile, locale)}</dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('position.columns.inventory')}</dt>
                    <dd className="font-medium tabular-nums">{formatTaka(f.inventory, locale)}</dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('position.columns.receivable')}</dt>
                    <dd className="font-medium tabular-nums">{formatTaka(f.receivable, locale)}</dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-slate-500">{t('position.columns.payable')}</dt>
                    <dd className="font-medium text-expense tabular-nums">{formatTaka(f.payable, locale)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>

          <div
            data-testid="report-position-fund-table"
            className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block"
          >
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-3">{t('position.columns.fund')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.cash')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.bank')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.mobile')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.inventory')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.receivable')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.payable')}</th>
                  <th className="px-3 py-3 text-right">{t('position.columns.netWorth')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.byFund.map((f) => (
                  <tr key={f.fundId} data-testid={`position-fund-table-row-${f.code}`} className="hover:bg-slate-50/60">
                    <td className="px-3 py-3 font-medium text-slate-900">
                      {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.cash, locale)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.bank, locale)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.mobile, locale)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.inventory, locale)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatTaka(f.receivable, locale)}</td>
                    <td className="px-3 py-3 text-right text-expense tabular-nums">{formatTaka(f.payable, locale)}</td>
                    <td className="px-3 py-3 text-right font-semibold tabular-nums">{formatTaka(f.netWorth, locale)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-900">
                <tr>
                  <td className="px-3 py-3">{t('common.total')}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.cash, locale)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.bank, locale)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.mobile, locale)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.inventory, locale)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.receivable, locale)}</td>
                  <td className="px-3 py-3 text-right text-expense tabular-nums">{formatTaka(report.payable, locale)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTaka(report.netWorth, locale)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {/* Liquid accounts & Party loans */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {report.liquidAccounts.length > 0 && (
          <section data-testid="position-liquid-accounts" className="flex flex-col gap-2.5">
            <h2 className="text-base font-semibold text-slate-900">{t('position.liquidAccountsTitle')}</h2>
            <ul className="flex flex-col gap-2">
              {report.liquidAccounts.map((acc) => (
                <li
                  key={acc.accountId}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">{acc.label}</p>
                    <p className="text-xs text-slate-500">
                      {displayName({ name: acc.fundName, nameBn: acc.fundNameBn }, locale)}
                    </p>
                  </div>
                  <span className="shrink-0 font-semibold tabular-nums text-slate-900">
                    {formatTaka(acc.balance, locale)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section data-testid="position-party-loans" className="flex flex-col gap-2.5">
          <h2 className="text-base font-semibold text-slate-900">{t('position.partyLoansTitle')}</h2>
          {report.partyLoans.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
              {t('position.noPartyLoans')}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {report.partyLoans.map((p) => (
                <li
                  key={p.partyId}
                  className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-slate-900">
                      {displayName({ name: p.name, nameBn: p.nameBn }, locale)}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      {t(`position.partyTypes.${p.partyType}`)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    {p.receivable !== 0 && (
                      <span className="text-slate-700 tabular-nums">
                        {t('position.columns.receivable')}: <strong>{formatTaka(p.receivable, locale)}</strong>
                      </span>
                    )}
                    {p.payable !== 0 && (
                      <span className="text-expense tabular-nums">
                        {t('position.columns.payable')}: <strong>{formatTaka(p.payable, locale)}</strong>
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function PositionLine({
  label,
  value,
  locale,
  emphasize = false,
  negativeTone = false,
}: {
  label: string;
  value: number;
  locale: 'bn' | 'en';
  emphasize?: boolean;
  negativeTone?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2',
        emphasize && 'border-t border-slate-100 pt-1.5 font-semibold text-slate-900',
      )}
    >
      <dt className={emphasize ? 'text-slate-900' : 'text-slate-600'}>{label}</dt>
      <dd className={cn('tabular-nums', negativeTone && value > 0 ? 'text-expense' : 'text-slate-900')}>
        {formatTaka(value, locale)}
      </dd>
    </div>
  );
}
