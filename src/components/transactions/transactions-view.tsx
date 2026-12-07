'use client';

import { FileText, Filter, Loader2, Paperclip, RotateCcw, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Money, type MoneyKind } from '@/components/ui/money';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { newIdempotencyKey } from '@/components/entry/entry-helpers';
import { Link, useRouter } from '@/i18n/navigation';
import { attachmentUrl } from '@/lib/attachment-url';
import { displayName } from '@/lib/display-name';
import { loadMoreTransactionsAction, reverseEntryAction } from '@/server/ledger/actions';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import { trimText } from '@/lib/text';
import type { TransactionFilterOptions, TransactionItemDto, TransactionsPageDto } from '@/server/ledger/transactions';

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function moneyKindForType(type: TransactionItemDto['type']): MoneyKind {
  if (type === 'income') return 'income';
  if (type === 'expense') return 'expense';
  if (type === 'transfer') return 'transfer';
  if (type.startsWith('goods_')) return 'goods';
  return 'neutral';
}

export interface AppliedFilters {
  search: string;
  fundId: string;
  headId: string;
  type: 'all' | 'income' | 'expense' | 'reversal';
  dateFrom: string;
  dateTo: string;
}

export function TransactionsView({
  slug,
  locale,
  options,
  initialFilters,
  initialPage,
}: {
  slug: string;
  locale: 'bn' | 'en';
  options: TransactionFilterOptions;
  initialFilters: AppliedFilters;
  initialPage: TransactionsPageDto;
}) {
  const t = useTranslations('transactions');
  const tLedgerErr = useTranslations('errors.ledger');
  const tUi = useTranslations('ui');
  const router = useRouter();

  const fundSelectId = useId();
  const headSelectId = useId();
  const typeSelectId = useId();
  const fromDateId = useId();
  const toDateId = useId();
  const reasonId = useId();
  const searchId = useId();

  const [items, setItems] = useState<TransactionItemDto[]>(initialPage.items);
  const [hasMore, setHasMore] = useState(initialPage.hasMore);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [filtersOpen, setFiltersOpen] = useState(
    Boolean(initialFilters.fundId || initialFilters.headId || initialFilters.type !== 'all' || initialFilters.dateFrom || initialFilters.dateTo),
  );
  const [draft, setDraft] = useState<AppliedFilters>(initialFilters);
  const [preview, setPreview] = useState<string | null>(null);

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

  // Infinite scroll trigger when bottom sentinel approaches viewport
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
    if (next.dateFrom) params.set('from', next.dateFrom);
    if (next.dateTo) params.set('to', next.dateTo);
    const qs = params.toString();
    router.replace(qs ? `/t/${slug}/transactions?${qs}` : `/t/${slug}/transactions`);
  }

  function handleClearFilters() {
    const clean: AppliedFilters = { search: '', fundId: '', headId: '', type: 'all', dateFrom: '', dateTo: '' };
    setDraft(clean);
    applyFilterUrl(clean);
  }

  function openReverseSheet(item: TransactionItemDto) {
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
          attachments: [],
          isReversed: false,
          canReverse: false,
        };
        const updated = prev.map((row) => (row.id === revTarget.id ? { ...row, isReversed: true, canReverse: false } : row));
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

  function attachmentLinks(item: TransactionItemDto) {
    return item.attachments.map((attachment) => {
      const url = attachmentUrl(slug, attachment.id);
      const className = 'inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-medium text-brand hover:bg-brand-soft';
      const content = <><Paperclip aria-hidden="true" className="size-3.5" />{t('attachment')}</>;
      return attachment.mime.startsWith('image/') ? (
        <button key={attachment.id} type="button" className={className} onClick={() => setPreview(url)}>{content}</button>
      ) : (
        <a key={attachment.id} href={url} target="_blank" rel="noopener noreferrer" className={className}>{content}</a>
      );
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {successNotice && (
        <div role="status" data-testid="tx-reverse-success" className="rounded-xl border border-emerald-200 bg-brand-soft px-4 py-3 text-sm font-medium text-brand">
          {successNotice}
        </div>
      )}

      <form role="search" className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        applyFilterUrl({ ...initialFilters, search: trimText(draft.search) });
      }}>
        <label htmlFor={searchId} className="sr-only">{t('searchPlaceholder')}</label>
        <input id={searchId} type="search" maxLength={100} data-testid="tx-search"
          value={draft.search} onChange={(event) => setDraft({ ...draft, search: event.target.value })}
          placeholder={t('searchPlaceholder')}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-base" />
        <Button type="submit" data-testid="tx-search-submit" className="min-h-11" aria-label={t('search')}>
          <Search aria-hidden="true" className="size-4" /><span className="hidden sm:inline">{t('search')}</span>
        </Button>
      </form>

      {/* Filter panel toggle & controls */}
      <section className="rounded-2xl border border-slate-200 bg-white">
        <button
          type="button"
          aria-expanded={filtersOpen}
          data-testid="tx-filters-toggle"
          onClick={() => setFiltersOpen((o) => !o)}
          className="flex min-h-12 w-full items-center justify-between px-4 text-sm font-medium text-slate-800 active:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
        >
          <span className="inline-flex items-center gap-2">
            <Filter aria-hidden="true" className="size-4 text-brand" />
            <span>{t('filters.toggle')}</span>
          </span>
        </button>

        {filtersOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyFilterUrl(draft);
            }}
            className="grid grid-cols-1 gap-3 border-t border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-5"
          >
            <div className="flex flex-col gap-1">
              <label htmlFor={fundSelectId} className="text-xs font-medium text-slate-600">
                {t('filters.fund')}
              </label>
              <select
                id={fundSelectId}
                data-testid="filter-fund"
                value={draft.fundId}
                onChange={(e) => setDraft((d) => ({ ...d, fundId: e.target.value }))}
                className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
              >
                <option value="">{t('filters.allFunds')}</option>
                {options.funds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={headSelectId} className="text-xs font-medium text-slate-600">
                {t('filters.head')}
              </label>
              <select
                id={headSelectId}
                data-testid="filter-head"
                value={draft.headId}
                onChange={(e) => setDraft((d) => ({ ...d, headId: e.target.value }))}
                className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
              >
                <option value="">{t('filters.allHeads')}</option>
                {options.heads.map((h) => (
                  <option key={h.id} value={h.id}>
                    {displayName({ name: h.name, nameBn: h.nameBn }, locale)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={typeSelectId} className="text-xs font-medium text-slate-600">
                {t('filters.type')}
              </label>
              <select
                id={typeSelectId}
                data-testid="filter-type"
                value={draft.type}
                onChange={(e) => setDraft((d) => ({ ...d, type: e.target.value as AppliedFilters['type'] }))}
                className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
              >
                <option value="all">{t('filters.allTypes')}</option>
                <option value="income">{t('filters.income')}</option>
                {!options.isCollector && <option value="expense">{t('filters.expense')}</option>}
                <option value="reversal">{t('filters.reversal')}</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={fromDateId} className="text-xs font-medium text-slate-600">
                {t('filters.dateFrom')}
              </label>
              <input
                id={fromDateId}
                data-testid="filter-from"
                type="date"
                value={draft.dateFrom}
                onChange={(e) => setDraft((d) => ({ ...d, dateFrom: e.target.value }))}
                className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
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
                value={draft.dateTo}
                onChange={(e) => setDraft((d) => ({ ...d, dateTo: e.target.value }))}
                className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
              />
            </div>

            <div className="flex gap-2 sm:col-span-2 lg:col-span-5">
              <Button type="submit" size="lg" data-testid="filter-apply-btn" className="flex-1 sm:flex-none">
                {t('filters.apply')}
              </Button>
              <Button type="button" variant="outline" size="lg" data-testid="filter-clear-btn" onClick={handleClearFilters}>
                {t('filters.clear')}
              </Button>
            </div>
          </form>
        )}
      </section>

      {items.length === 0 ? (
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
          {/* Mobile card list (< 1024px) */}
          <ul data-testid="tx-mobile-list" className="flex flex-col gap-2.5 lg:hidden">
            {items.map((it) => {
              const mKind = moneyKindForType(it.type);
              return (
                <li
                  key={it.id}
                  data-testid="tx-row"
                  data-tx-id={it.id}
                  className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-900">{labelForItem(it)}</p>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {fundLabelForItem(it)}
                        {it.paymentMethodLabel ? ` · ${it.paymentMethodLabel}` : ''}
                        {' · '}
                        <span className="tabular-nums">{it.entryDate}</span>
                      </p>
                    </div>
                    <Money value={it.amount} locale={locale} kind={mKind} kindLabel={tUi(`moneyKind.${mKind}`)} />
                  </div>

                  {(it.donorName || it.payerName || it.reversalReason) && (
                    <p className="text-xs text-slate-600">
                      {payerLabelForItem(it) ?? it.reversalReason}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                      {t(`types.${it.type}`)}
                    </span>
                    {it.isReversed && (
                      <span data-testid="tx-reversed-badge" className="rounded-full bg-rose-100 px-2.5 py-1 text-xs font-semibold text-expense">
                        {t('reversedBadge')}
                      </span>
                    )}
                    {it.receiptId && (
                      <Link
                        href={`/t/${slug}/receipts/${it.receiptId}`}
                        data-testid="tx-receipt-link"
                        className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-medium text-brand hover:bg-brand-soft"
                      >
                        <FileText aria-hidden="true" className="size-3.5" />
                        <span>{it.receiptNo ?? t('openReceipt')}</span>
                      </Link>
                    )}
                    {it.slipNumber && <span className="break-all text-xs text-slate-600">{t('slipNumber', { number: it.slipNumber })}</span>}
                    {attachmentLinks(it)}
                    {it.canReverse && (
                      <Button
                        type="button"
                        variant="outline"
                        data-testid={`tx-reverse-btn-${it.id}`}
                        onClick={() => openReverseSheet(it)}
                        className="ml-auto border-rose-200 text-expense hover:bg-rose-50"
                      >
                        <RotateCcw aria-hidden="true" className="size-3.5" />
                        <span>{t('reverseBtn')}</span>
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {/* Desktop table (>= 1024px) */}
          <div data-testid="tx-desktop-table" className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">{t('columns.date')}</th>
                  <th className="px-4 py-3">{t('columns.details')}</th>
                  <th className="px-4 py-3">{t('columns.method')}</th>
                  <th className="px-4 py-3 text-right">{t('columns.amount')}</th>
                  <th className="px-4 py-3">{t('columns.status')}</th>
                  <th className="px-4 py-3 text-right">{t('columns.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((it) => {
                  const mKind = moneyKindForType(it.type);
                  return (
                    <tr key={it.id} data-testid="tx-table-row" data-tx-id={it.id} className="hover:bg-slate-50/60">
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">{it.entryDate}</td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{labelForItem(it)}</p>
                        <p className="text-xs text-slate-500">
                          {fundLabelForItem(it)}
                          {payerLabelForItem(it) ? ` · ${payerLabelForItem(it)}` : ''}
                        </p>
                        {it.slipNumber && <p className="break-all text-xs text-slate-600">{t('slipNumber', { number: it.slipNumber })}</p>}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{it.paymentMethodLabel ?? '—'}</td>
                      <td className="px-4 py-3 text-right">
                        <Money value={it.amount} locale={locale} kind={mKind} kindLabel={tUi(`moneyKind.${mKind}`)} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                            {t(`types.${it.type}`)}
                          </span>
                          {it.isReversed && (
                            <span data-testid="tx-table-reversed-badge" className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-expense">
                              {t('reversedBadge')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-2">
                          {it.receiptId && (
                            <Link
                              href={`/t/${slug}/receipts/${it.receiptId}`}
                              data-testid="tx-table-receipt-link"
                              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-medium text-brand hover:bg-brand-soft"
                            >
                              <FileText aria-hidden="true" className="size-3.5" />
                              <span>{it.receiptNo ?? t('openReceipt')}</span>
                            </Link>
                          )}
                          {attachmentLinks(it)}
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

      <BottomSheet open={Boolean(preview)} onClose={() => setPreview(null)} title={t('attachment')} closeLabel={t('closeAttachment')}>
        {preview && (
          // eslint-disable-next-line @next/next/no-img-element -- The attached image is already compressed.
          <img src={preview} alt={t('attachment')} className="mx-auto max-h-[65dvh] max-w-full rounded-lg object-contain" />
        )}
      </BottomSheet>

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
