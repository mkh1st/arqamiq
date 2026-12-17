'use client';

import { Calendar, Eye, FileText, Loader2, Paperclip, RotateCcw, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useCallback, useEffect, useId, useRef, useState, useTransition } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Money, type MoneyKind } from '@/components/ui/money';
import { EmptyState, ErrorState, SkeletonList } from '@/components/ui/states';
import { newIdempotencyKey } from '@/components/entry/entry-helpers';
import { Link, useRouter } from '@/i18n/navigation';
import { attachmentUrl } from '@/lib/attachment-url';
import { isEntryDate } from '@/lib/date';
import { displayName } from '@/lib/display-name';
import { formatPaperSlipDisplay } from '@/lib/receipt-book-page';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import { loadMoreTransactionsAction, reverseEntryAction } from '@/server/ledger/actions';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import { linkReceiptPageAction } from '@/server/receipt-books/actions';
import type { TransactionFilterOptions, TransactionItemDto, TransactionsPageDto } from '@/server/ledger/transactions';

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function LinkReceiptPageForm({ slug, entryId, onLinked }: {
  slug: string;
  entryId: string;
  onLinked: (page: number, bookNumber: string) => void;
}) {
  const t = useTranslations('receiptBooks');
  const [error, submit, pending] = useActionState(async (_: string | null, form: FormData) => {
    const result = await linkReceiptPageAction(slug, entryId, form);
    if (typeof result === 'string') return result;
    onLinked(result.page, result.bookNumber);
    return null;
  }, null);
  return <form action={submit} className="grid gap-2 rounded-lg border p-3">
    <label className="grid gap-1 text-sm font-medium">{t('linkPage')}
      <Input name="page" inputMode="numeric" maxLength={6} required />
    </label>
    <Button type="submit" disabled={pending} variant="outline">{pending ? t('saving') : t('linkSubmit')}</Button>
    {error && <p role="alert" className="text-sm text-expense">{t(`linkResult.${error}`)}</p>}
  </form>;
}

export type TxDateRangePreset = 'all' | 'today' | 'month' | 'year' | 'custom';

const DATE_PRESETS: readonly TxDateRangePreset[] = ['all', 'today', 'month', 'year', 'custom'];

function moneyKindForType(type: TransactionItemDto['type']): MoneyKind {
  if (type === 'income') return 'income';
  if (type === 'expense') return 'expense';
  if (type === 'transfer') return 'transfer';
  if (type.startsWith('goods_')) return 'goods';
  return 'neutral';
}

function typeBadgeClass(type: TransactionItemDto['type']): string {
  if (type === 'income' || type === 'goods_receipt' || type === 'goods_sale') {
    return 'bg-emerald-50 text-emerald-900 border border-emerald-200';
  }
  if (type === 'expense' || type === 'reversal') {
    return 'bg-rose-50 text-rose-900 border border-rose-200';
  }
  return 'bg-slate-100 text-slate-700 border border-slate-200';
}

function formatReceiptSlip(
  it: Pick<TransactionItemDto, 'receiptNo' | 'slipNumber' | 'receiptBookNumber'>,
  locale: 'bn' | 'en',
): string | null {
  const slip = formatPaperSlipDisplay(it.slipNumber, it.receiptBookNumber, locale);
  if (it.receiptNo && slip) return `${it.receiptNo} / ${slip}`;
  if (it.receiptNo) return it.receiptNo;
  if (slip) return slip;
  return null;
}

export interface AppliedFilters {
  search: string;
  fundId: string;
  headId: string;
  type: 'all' | 'income' | 'expense' | 'reversal';
  range: TxDateRangePreset;
  dateFrom: string;
  dateTo: string;
}

export function TransactionsView({
  slug,
  locale,
  today,
  options,
  initialFilters,
  initialPage,
}: {
  slug: string;
  locale: 'bn' | 'en';
  today: string;
  options: TransactionFilterOptions;
  initialFilters: AppliedFilters;
  initialPage: TransactionsPageDto;
}) {
  const t = useTranslations('transactions');
  const tLedgerErr = useTranslations('errors.ledger');
  const tUi = useTranslations('ui');
  const router = useRouter();
  const [filtering, startFilterTransition] = useTransition();

  const headSelectId = useId();
  const fromDateId = useId();
  const toDateId = useId();
  const reasonId = useId();
  const searchId = useId();

  const [items, setItems] = useState<TransactionItemDto[]>(initialPage.items);
  const [hasMore, setHasMore] = useState(initialPage.hasMore);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [searchDraft, setSearchDraft] = useState(initialFilters.search);
  const [customOpen, setCustomOpen] = useState(initialFilters.range === 'custom');
  const [customFrom, setCustomFrom] = useState(initialFilters.dateFrom);
  const [customTo, setCustomTo] = useState(initialFilters.dateTo);
  const [rangeError, setRangeError] = useState<string | null>(null);

  const [detailTarget, setDetailTarget] = useState<TransactionItemDto | null>(null);
  const [revTarget, setRevTarget] = useState<TransactionItemDto | null>(null);
  const [revReason, setRevReason] = useState('');
  const [revIdemKey, setRevIdemKey] = useState('');
  const [revErr, setRevErr] = useState<string | null>(null);
  const [revPending, setRevPending] = useState(false);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement>(null);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore || !nextCursor) return;
    setLoadingMore(true);
    setLoadErr(null);
    try {
      const res = await loadMoreTransactionsAction(slug, {
        search: initialFilters.search || null,
        fundId: initialFilters.fundId || null,
        headId: initialFilters.headId || null,
        type: initialFilters.type,
        dateFrom: initialFilters.dateFrom || null,
        dateTo: initialFilters.dateTo || null,
        limit: 20,
        cursor: nextCursor,
      });
      if (!res.ok) {
        setLoadErr(KNOWN_ERRORS.has(res.code) ? tLedgerErr(res.code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR'));
        return;
      }
      setItems((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...res.data.items.filter((i) => !seen.has(i.id))];
      });
      setHasMore(res.data.hasMore);
      setNextCursor(res.data.nextCursor);
    } catch {
      setLoadErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, hasMore, nextCursor, slug, initialFilters, tLedgerErr]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void handleLoadMore();
        }
      },
      { rootMargin: '160px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, handleLoadMore]);

  function applyFilterUrl(next: AppliedFilters) {
    const params = new URLSearchParams();
    if (next.search) params.set('q', next.search);
    if (next.fundId) params.set('fund', next.fundId);
    if (next.headId) params.set('head', next.headId);
    if (next.type !== 'all') params.set('type', next.type);
    if (next.range !== 'all') params.set('range', next.range);
    if (next.range === 'custom') {
      if (next.dateFrom) params.set('from', next.dateFrom);
      if (next.dateTo) params.set('to', next.dateTo);
    }
    const qs = params.toString();
    startFilterTransition(() => {
      router.replace(qs ? `/t/${slug}/transactions?${qs}` : `/t/${slug}/transactions`);
    });
  }

  function handleSelectRange(preset: TxDateRangePreset) {
    setRangeError(null);
    if (preset === 'custom') {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    let dateFrom = '';
    let dateTo = '';
    if (preset === 'today') {
      dateFrom = today;
      dateTo = today;
    } else if (preset === 'month') {
      dateFrom = `${today.slice(0, 7)}-01`;
      dateTo = today;
    } else if (preset === 'year') {
      dateFrom = `${today.slice(0, 4)}-01-01`;
      dateTo = today;
    }
    applyFilterUrl({ ...initialFilters, range: preset, dateFrom, dateTo });
  }

  function handleApplyCustomRange(e: React.FormEvent) {
    e.preventDefault();
    if ((customFrom && !isEntryDate(customFrom)) || (customTo && !isEntryDate(customTo))) {
      setRangeError(t('ranges.invalidRange'));
      return;
    }
    if (customFrom && customTo && customFrom > customTo) {
      setRangeError(t('ranges.invalidRange'));
      return;
    }
    if (!customFrom && !customTo) {
      setRangeError(t('ranges.invalidRange'));
      return;
    }
    setRangeError(null);
    applyFilterUrl({ ...initialFilters, range: 'custom', dateFrom: customFrom, dateTo: customTo });
  }

  function handleClearFilters() {
    setSearchDraft('');
    setCustomOpen(false);
    setCustomFrom('');
    setCustomTo('');
    setRangeError(null);
    applyFilterUrl({
      search: '',
      fundId: '',
      headId: '',
      type: 'all',
      range: 'all',
      dateFrom: '',
      dateTo: '',
    });
  }

  function openReverseSheet(item: TransactionItemDto) {
    setDetailTarget(null);
    setRevTarget(item);
    setRevReason('');
    setRevErr(null);
    setRevIdemKey(newIdempotencyKey());
  }

  async function handleConfirmReverse() {
    if (!revTarget || revPending) return;
    const trimmed = trimText(revReason);
    if (trimmed.length < 1) {
      setRevErr(t('reverse.reasonRequired'));
      return;
    }

    setRevPending(true);
    setRevErr(null);
    try {
      const res = await reverseEntryAction(slug, {
        entryId: revTarget.id,
        reason: trimmed,
        idempotencyKey: revIdemKey,
      });
      if (!res.ok) {
        setRevErr(KNOWN_ERRORS.has(res.code) ? tLedgerErr(res.code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR'));
        return;
      }

      setItems((prev) => {
        const revRow: TransactionItemDto = {
          id: res.data.entry.id,
          type: 'reversal',
          entryDate: res.data.entry.entryDate,
          createdAtMs: res.data.entry.createdAt.getTime(),
          amount: revTarget.amount,
          isInKind: revTarget.isInKind,
          memo: null,
          payerName: revTarget.payerName,
          reversesEntryId: revTarget.id,
          reversalReason: trimmed,
          fundId: revTarget.fundId,
          fundName: revTarget.fundName,
          fundNameBn: revTarget.fundNameBn,
          headId: revTarget.headId,
          headName: revTarget.headName,
          headNameBn: revTarget.headNameBn,
          subtypeName: revTarget.subtypeName,
          subtypeNameBn: revTarget.subtypeNameBn,
          paymentMethodLabel: revTarget.paymentMethodLabel,
          donorName: revTarget.donorName,
          donorNameBn: revTarget.donorNameBn,
          creatorName: revTarget.creatorName,
          receiptId: null,
          receiptNo: null,
          slipNumber: null,
          receiptBookNumber: null,
          attachments: [],
          isReversed: false,
          canReverse: false,
        };
        const updated = prev.map((row) => (row.id === revTarget.id ? { ...row, isReversed: true, canReverse: false, canLinkReceiptPage: false } : row));
        return initialFilters.search ? updated : [revRow, ...updated.filter((r) => r.id !== revRow.id)];
      });
      setRevTarget(null);
      setSuccessNotice(t('reverse.success'));
      router.refresh();
    } catch {
      setRevErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setRevPending(false);
    }
  }

  const labelForItem = (it: TransactionItemDto) => {
    const head = it.headName ? displayName({ name: it.headName, nameBn: it.headNameBn }, locale) : t(`types.${it.type}`);
    const sub = it.subtypeName ? displayName({ name: it.subtypeName, nameBn: it.subtypeNameBn }, locale) : null;
    return sub ? `${head} · ${sub}` : head;
  };

  const fundLabelForItem = (it: TransactionItemDto) =>
    it.fundName ? displayName({ name: it.fundName, nameBn: it.fundNameBn }, locale) : '—';

  const payerLabelForItem = (it: TransactionItemDto) =>
    it.donorName ? displayName({ name: it.donorName, nameBn: it.donorNameBn }, locale) : it.payerName;

  const hasAnyFilter = Boolean(
    initialFilters.search ||
      initialFilters.fundId ||
      initialFilters.headId ||
      initialFilters.type !== 'all' ||
      initialFilters.range !== 'all',
  );

  const typeOptions: readonly AppliedFilters['type'][] = options.isCollector
    ? ['all', 'income', 'reversal']
    : ['all', 'income', 'expense', 'reversal'];

  return (
    <div className="flex flex-col gap-4">
      {successNotice && (
        <div role="status" data-testid="tx-reverse-success" className="rounded-xl border border-emerald-200 bg-brand-soft px-4 py-3 text-sm font-medium text-brand">
          {successNotice}
        </div>
      )}

      {/* Search + Always-visible Fund, Income/Expense & Date Range filter buttons */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4">
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            applyFilterUrl({ ...initialFilters, search: trimText(searchDraft) });
          }}
        >
          <label htmlFor={searchId} className="sr-only">{t('searchPlaceholder')}</label>
          <input
            id={searchId}
            type="search"
            maxLength={100}
            data-testid="tx-search"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder={t('searchPlaceholder')}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-base"
          />
          <Button type="submit" data-testid="tx-search-submit" className="min-h-11" aria-label={t('search')}>
            <Search aria-hidden="true" className="size-4" />
            <span className="hidden sm:inline">{t('search')}</span>
          </Button>
        </form>

        {/* Fund buttons */}
        <div role="group" aria-label={t('filters.fund')} className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={!initialFilters.fundId}
            data-testid="tx-fund-all"
            onClick={() => applyFilterUrl({ ...initialFilters, fundId: '' })}
            className={cn(
              'inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-semibold transition-colors active:scale-[0.98]',
              !initialFilters.fundId
                ? 'border-brand bg-brand text-white shadow-xs'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100',
            )}
          >
            {t('filters.allFunds')}
          </button>
          {options.funds.map((f) => {
            const active = initialFilters.fundId === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                data-testid={`tx-fund-${f.code}`}
                onClick={() => applyFilterUrl({ ...initialFilters, fundId: f.id })}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-semibold transition-colors active:scale-[0.98]',
                  active
                    ? 'border-brand bg-brand text-white shadow-xs'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100',
                )}
              >
                {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
              </button>
            );
          })}
        </div>

        {/* Income / Expense / Reversal buttons */}
        <div role="group" aria-label={t('filters.type')} className="flex flex-wrap gap-1.5">
          {typeOptions.map((opt) => {
            const active = initialFilters.type === opt;
            const label =
              opt === 'all'
                ? t('filters.allTypes')
                : opt === 'income'
                  ? t('filters.income')
                  : opt === 'expense'
                    ? t('filters.expense')
                    : t('filters.reversal');
            const activeColors =
              opt === 'income'
                ? 'border-income bg-income text-white'
                : opt === 'expense' || opt === 'reversal'
                  ? 'border-expense bg-expense text-white'
                  : 'border-brand bg-brand-soft text-brand';
            return (
              <button
                key={opt}
                type="button"
                aria-pressed={active}
                data-testid={`tx-type-${opt}`}
                onClick={() => applyFilterUrl({ ...initialFilters, type: opt })}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-xl border px-3 text-xs font-semibold transition-colors active:scale-[0.98]',
                  active ? activeColors : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Date range filter (like Reports) */}
        <div className="flex flex-col gap-2.5 border-t border-slate-100 pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label={t('ranges.custom')} className="flex flex-wrap gap-1.5">
              {DATE_PRESETS.map((preset) => {
                const active = customOpen ? preset === 'custom' : initialFilters.range === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={active}
                    data-testid={`tx-range-${preset}`}
                    onClick={() => handleSelectRange(preset)}
                    className={cn(
                      'inline-flex min-h-11 items-center rounded-xl border px-3 text-xs font-medium transition-colors active:scale-[0.98]',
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

            {(initialFilters.dateFrom || initialFilters.dateTo) && (
              <span
                data-testid="tx-active-date-range"
                className="inline-flex items-center gap-1.5 text-xs font-medium tabular-nums text-slate-600"
              >
                <Calendar aria-hidden="true" className="size-3.5 text-slate-400" />
                <span>
                  {t('ranges.activeRange', {
                    from: initialFilters.dateFrom || '…',
                    to: initialFilters.dateTo || '…',
                  })}
                </span>
              </span>
            )}
          </div>

          {customOpen && (
            <form onSubmit={handleApplyCustomRange} className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:items-end">
              <div className="flex flex-col gap-1">
                <label htmlFor={fromDateId} className="text-xs font-medium text-slate-600">
                  {t('filters.dateFrom')}
                </label>
                <input
                  id={fromDateId}
                  data-testid="filter-from"
                  type="date"
                  value={customFrom}
                  onChange={(e) => {
                    setCustomFrom(e.target.value);
                    setRangeError(null);
                  }}
                  className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={toDateId} className="text-xs font-medium text-slate-600">
                  {t('filters.dateTo')}
                </label>
                <input
                  id={toDateId}
                  data-testid="filter-to"
                  type="date"
                  value={customTo}
                  onChange={(e) => {
                    setCustomTo(e.target.value);
                    setRangeError(null);
                  }}
                  className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                />
              </div>
              <Button type="submit" size="lg" data-testid="filter-apply-btn" className="w-full">
                {t('filters.apply')}
              </Button>
              {rangeError && (
                <p role="alert" className="text-xs font-medium text-expense sm:col-span-3">
                  {rangeError}
                </p>
              )}
            </form>
          )}

          {/* Optional head selector + clear */}
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={headSelectId} className="sr-only">
              {t('filters.head')}
            </label>
            <select
              id={headSelectId}
              data-testid="filter-head"
              value={initialFilters.headId}
              onChange={(e) => applyFilterUrl({ ...initialFilters, headId: e.target.value })}
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 sm:max-w-xs"
            >
              <option value="">{t('filters.allHeads')}</option>
              {options.heads.map((h) => (
                <option key={h.id} value={h.id}>
                  {displayName({ name: h.name, nameBn: h.nameBn }, locale)}
                </option>
              ))}
            </select>
            {hasAnyFilter && (
              <Button type="button" variant="outline" data-testid="filter-clear-btn" onClick={handleClearFilters}>
                {t('filters.clear')}
              </Button>
            )}
          </div>
        </div>
      </section>

      {filtering ? (
        <SkeletonList count={5} label={tUi('loading')} />
      ) : items.length === 0 ? (
        <EmptyState
          title={t('empty')}
          action={
            <Button asChild size="lg">
              <Link href={`/t/${slug}/entry`}>{t('newEntry')}</Link>
            </Button>
          }
        />
      ) : (
        <>
          {/* Mobile card list (< 1024px): strictly max 2 lines per row */}
          <ul data-testid="tx-mobile-list" className="flex flex-col gap-2 lg:hidden">
            {items.map((it) => {
              const mKind = moneyKindForType(it.type);
              const receiptSlip = formatReceiptSlip(it, locale);
              return (
                <li
                  key={it.id}
                  data-testid="tx-row"
                  data-tx-id={it.id}
                  className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2"
                >
                  {/* Line 1: Head/Subtype (opens details) + Amount */}
                  <button
                    type="button"
                    data-testid={`tx-detail-trigger-${it.id}`}
                    onClick={() => setDetailTarget(it)}
                    className="flex min-h-11 w-full min-w-0 items-center justify-between gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">
                      {labelForItem(it)}
                    </span>
                    <Money
                      value={it.amount}
                      locale={locale}
                      kind={mKind}
                      kindLabel={tUi(`moneyKind.${mKind}`)}
                      className="shrink-0 whitespace-nowrap text-sm"
                    />
                  </button>

                  {/* Line 2 (single line): Category badge, Receipt/Slip (/), Reverse */}
                  <div className="flex flex-nowrap items-center gap-1.5 overflow-hidden">
                    <span
                      className={cn(
                        'shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium',
                        typeBadgeClass(it.type),
                      )}
                    >
                      {t(`types.${it.type}`)}
                    </span>
                    {it.isReversed && (
                      <span
                        data-testid="tx-reversed-badge"
                        className="shrink-0 whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-expense"
                      >
                        {t('reversedBadge')}
                      </span>
                    )}
                    {it.receiptId ? (
                      <Link
                        href={`/t/${slug}/receipts/${it.receiptId}`}
                        data-testid="tx-receipt-link"
                        className="inline-flex min-h-11 min-w-0 shrink items-center gap-1 truncate rounded-md border border-slate-200 px-2 text-[11px] font-medium tabular-nums text-brand hover:bg-brand-soft"
                      >
                        <FileText aria-hidden="true" className="size-3 shrink-0" />
                        <span className="truncate">{receiptSlip ?? t('openReceipt')}</span>
                      </Link>
                    ) : receiptSlip ? (
                      <span data-testid="tx-slip-text" className="min-w-0 truncate text-[11px] font-medium tabular-nums text-slate-600">
                        {receiptSlip}
                      </span>
                    ) : null}
                    {it.canReverse && (
                      <button
                        type="button"
                        data-testid={`tx-reverse-btn-${it.id}`}
                        onClick={() => openReverseSheet(it)}
                        className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-rose-200 px-2.5 text-[11px] font-medium text-expense hover:bg-rose-50 active:scale-[0.98]"
                      >
                        <RotateCcw aria-hidden="true" className="size-3 shrink-0" />
                        <span>{t('reverseBtn')}</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {/* Desktop table (>= 1024px): minimal rows (fund & attachments live in details popup) */}
          <div data-testid="tx-desktop-table" className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">{t('columns.details')}</th>
                  <th className="px-4 py-3">{t('columns.categorySlip')}</th>
                  <th className="px-4 py-3 text-right">{t('columns.amount')}</th>
                  <th className="px-4 py-3 text-right">{t('columns.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((it) => {
                  const mKind = moneyKindForType(it.type);
                  const receiptSlip = formatReceiptSlip(it, locale);
                  const payer = payerLabelForItem(it);
                  return (
                    <tr key={it.id} data-testid="tx-table-row" data-tx-id={it.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          data-testid={`tx-table-detail-trigger-${it.id}`}
                          onClick={() => setDetailTarget(it)}
                          className="text-left hover:text-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                        >
                          <p className="font-medium text-slate-900">{labelForItem(it)}</p>
                          <p className="text-[11px] tabular-nums text-slate-500">
                            {it.entryDate}
                            {payer ? ` · ${payer}` : ''}
                            {it.paymentMethodLabel ? ` · ${it.paymentMethodLabel}` : ''}
                          </p>
                        </button>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', typeBadgeClass(it.type))}>
                            {t(`types.${it.type}`)}
                          </span>
                          {it.isReversed && (
                            <span data-testid="tx-table-reversed-badge" className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-expense">
                              {t('reversedBadge')}
                            </span>
                          )}
                          {it.receiptId ? (
                            <Link
                              href={`/t/${slug}/receipts/${it.receiptId}`}
                              data-testid="tx-table-receipt-link"
                              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium tabular-nums text-brand hover:bg-brand-soft"
                            >
                              <FileText aria-hidden="true" className="size-3.5" />
                              <span>{receiptSlip ?? t('openReceipt')}</span>
                            </Link>
                          ) : receiptSlip ? (
                            <span className="text-xs font-medium tabular-nums text-slate-600">{receiptSlip}</span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Money value={it.amount} locale={locale} kind={mKind} kindLabel={tUi(`moneyKind.${mKind}`)} />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            data-testid={`tx-table-detail-btn-${it.id}`}
                            onClick={() => setDetailTarget(it)}
                          >
                            <Eye aria-hidden="true" className="size-3.5" />
                            <span>{t('details.openBtn')}</span>
                          </Button>
                          {it.canReverse && (
                            <Button
                              type="button"
                              variant="outline"
                              data-testid={`tx-table-reverse-btn-${it.id}`}
                              onClick={() => openReverseSheet(it)}
                              className="border-rose-200 text-expense hover:bg-rose-50"
                            >
                              <RotateCcw aria-hidden="true" className="size-3.5" />
                              <span>{t('reverseBtn')}</span>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {loadErr && <ErrorState title={loadErr} retryLabel={tUi('retry')} onRetry={handleLoadMore} />}

      {hasMore && (
        <div className="flex flex-col items-center gap-2 pt-1">
          <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={loadingMore}
            data-testid="tx-load-more-btn"
            onClick={handleLoadMore}
            className="w-full sm:w-auto"
          >
            {loadingMore && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            <span>{loadingMore ? t('loadingMore') : t('loadMore')}</span>
          </Button>
        </div>
      )}

      {/* Transaction Details Popup */}
      <BottomSheet
        open={detailTarget !== null}
        onClose={() => setDetailTarget(null)}
        title={t('details.title')}
        closeLabel={t('details.close')}
      >
        {detailTarget && (
          <div data-testid="tx-details-sheet" className="flex flex-col gap-4 pb-2">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', typeBadgeClass(detailTarget.type))}>
                  {t(`types.${detailTarget.type}`)}
                </span>
                {detailTarget.isReversed && (
                  <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-expense">
                    {t('reversedBadge')}
                  </span>
                )}
              </div>
              <Money
                value={detailTarget.amount}
                locale={locale}
                kind={moneyKindForType(detailTarget.type)}
                kindLabel={tUi(`moneyKind.${moneyKindForType(detailTarget.type)}`)}
                className="text-lg"
              />
            </div>

            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              <dt className="text-slate-500">{t('details.date')}</dt>
              <dd className="text-right font-medium tabular-nums text-slate-900">{detailTarget.entryDate}</dd>

              <dt className="text-slate-500">{t('details.fund')}</dt>
              <dd className="text-right font-medium text-slate-900">{fundLabelForItem(detailTarget)}</dd>

              <dt className="text-slate-500">{t('details.head')}</dt>
              <dd className="text-right font-medium text-slate-900">{labelForItem(detailTarget)}</dd>

              {detailTarget.paymentMethodLabel && (
                <>
                  <dt className="text-slate-500">{t('details.method')}</dt>
                  <dd className="text-right font-medium text-slate-900">{detailTarget.paymentMethodLabel}</dd>
                </>
              )}

              {payerLabelForItem(detailTarget) && (
                <>
                  <dt className="text-slate-500">{t('details.payer')}</dt>
                  <dd className="text-right font-medium text-slate-900">{payerLabelForItem(detailTarget)}</dd>
                </>
              )}

              {formatReceiptSlip(detailTarget, locale) && (
                <>
                  <dt className="text-slate-500">{t('details.receiptSlip')}</dt>
                  <dd className="break-all text-right font-medium tabular-nums text-slate-900">
                    {formatReceiptSlip(detailTarget, locale)}
                  </dd>
                </>
              )}

              {detailTarget.creatorName && (
                <>
                  <dt className="text-slate-500">{t('details.recordedBy')}</dt>
                  <dd className="text-right font-medium text-slate-900">{detailTarget.creatorName}</dd>
                </>
              )}

              {detailTarget.memo && (
                <>
                  <dt className="text-slate-500">{t('details.memo')}</dt>
                  <dd className="break-words text-right text-slate-800">{detailTarget.memo}</dd>
                </>
              )}

              {detailTarget.reversalReason && (
                <>
                  <dt className="text-slate-500">{t('details.reversalReason')}</dt>
                  <dd className="break-words text-right text-rose-800">{detailTarget.reversalReason}</dd>
                </>
              )}
            </dl>

            {detailTarget.canLinkReceiptPage && <LinkReceiptPageForm key={detailTarget.id} slug={slug} entryId={detailTarget.id}
              onLinked={(page, bookNumber) => {
                const update = { slipNumber: String(page), receiptBookNumber: bookNumber, canLinkReceiptPage: false };
                setItems((items) => items.map((item) => item.id === detailTarget.id ? { ...item, ...update } : item));
                setDetailTarget((item) => item?.id === detailTarget.id ? { ...item, ...update } : item);
              }} />}
            {detailTarget.attachments.length > 0 && (
              <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
                <span className="text-xs font-semibold text-slate-600">{t('details.attachments')}</span>
                <div className="flex flex-col gap-2">
                  {detailTarget.attachments.map((att) => {
                    const url = attachmentUrl(slug, att.id);
                    return att.mime.startsWith('image/') ? (
                      // eslint-disable-next-line @next/next/no-img-element -- The attached image is already compressed.
                      <img
                        key={att.id}
                        src={url}
                        alt={t('attachment')}
                        className="mx-auto max-h-[50dvh] max-w-full rounded-lg border border-slate-200 object-contain"
                      />
                    ) : (
                      <a
                        key={att.id}
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-medium text-brand hover:bg-brand-soft"
                      >
                        <Paperclip aria-hidden="true" className="size-4" />
                        <span>{t('attachment')}</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              {detailTarget.receiptId && (
                <Button asChild variant="secondary" size="lg" className="flex-1">
                  <Link href={`/t/${slug}/receipts/${detailTarget.receiptId}`} data-testid="tx-detail-receipt-link">
                    <FileText aria-hidden="true" className="size-4" />
                    <span>{t('openReceipt')}</span>
                  </Link>
                </Button>
              )}
              {detailTarget.canReverse && (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  data-testid="tx-detail-reverse-btn"
                  onClick={() => openReverseSheet(detailTarget)}
                  className="flex-1 border-rose-200 text-expense hover:bg-rose-50"
                >
                  <RotateCcw aria-hidden="true" className="size-4" />
                  <span>{t('reverseBtn')}</span>
                </Button>
              )}
            </div>
          </div>
        )}
      </BottomSheet>

      <BottomSheet
        open={revTarget !== null}
        onClose={() => {
          if (!revPending) setRevTarget(null);
        }}
        title={t('reverse.title')}
        description={t('reverse.desc')}
        closeLabel={t('reverse.close')}
      >
        {revTarget && (
          <div className="flex flex-col gap-4 pb-2">
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
              <div>
                <p className="font-semibold text-slate-900">{labelForItem(revTarget)}</p>
                <p className="text-xs tabular-nums text-slate-500">
                  {fundLabelForItem(revTarget)} · {revTarget.entryDate}
                </p>
              </div>
              <Money value={revTarget.amount} locale={locale} kind={moneyKindForType(revTarget.type)} />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-sm font-medium text-slate-800">
                {t('reverse.reasonLabel')}
              </label>
              <textarea
                id={reasonId}
                rows={3}
                maxLength={500}
                data-testid="reverse-reason-input"
                value={revReason}
                onChange={(e) => {
                  setRevReason(e.target.value);
                  setRevErr(null);
                }}
                placeholder={t('reverse.reasonPlaceholder')}
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
            </div>

            {revErr && <ErrorState title={revErr} />}

            <Button
              type="button"
              variant="destructive"
              size="lg"
              disabled={revPending}
              data-testid="reverse-confirm-btn"
              onClick={handleConfirmReverse}
              className="w-full"
            >
              {revPending && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
              <span>{revPending ? t('reverse.submitting') : t('reverse.submit')}</span>
            </Button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
