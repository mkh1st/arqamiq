'use client';

import {
  Banknote,
  FileText,
  HandHeart,
  Loader2,
  MapPin,
  Package,
  Plus,
  Trash2,
  Warehouse,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { Link, useRouter } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import type { DisposeGoodsResultData, GoodsItemDto, GoodsPageDataDto } from '@/server/ledger/goods';
import { storeGoodsItemAction } from '@/server/ledger/goods-actions';
import { GoodsDisposalSheets } from './goods-disposal-sheets';

type GoodsFilter =
  | 'all'
  | 'received'
  | 'stored'
  | 'partially_disposed'
  | 'sold'
  | 'distributed'
  | 'written_off'
  | 'valued'
  | 'unvalued';
const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function statusBadgeClass(status: GoodsItemDto['status']): string {
  switch (status) {
    case 'received':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'stored':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'partially_disposed':
      return 'border-sky-200 bg-sky-50 text-sky-800';
    case 'sold':
    case 'distributed':
      return 'border-slate-200 bg-slate-100 text-slate-700';
    case 'written_off':
      return 'border-rose-200 bg-rose-50 text-rose-800';
  }
}

export function GoodsView({
  slug,
  locale,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  initialData: GoodsPageDataDto;
}) {
  const t = useTranslations('goods');
  const tUi = useTranslations('ui');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const locationInputId = useId();
  const noteInputId = useId();

  const [data, setData] = useState<GoodsPageDataDto>(initialData);
  const [filter, setFilter] = useState<GoodsFilter>('all');
  const [banner, setBanner] = useState<string | null>(null);

  const [storeTarget, setStoreTarget] = useState<GoodsItemDto | null>(null);
  const [storeLocation, setStoreLocation] = useState('');
  const [storeNote, setStoreNote] = useState('');
  const [storeErr, setStoreErr] = useState<string | null>(null);
  const [storing, setStoring] = useState(false);

  const [sellTarget, setSellTarget] = useState<GoodsItemDto | null>(null);
  const [distributeTarget, setDistributeTarget] = useState<GoodsItemDto | null>(null);
  const [writeOffTarget, setWriteOffTarget] = useState<GoodsItemDto | null>(null);

  const countFmt = useMemo(
    () => new Intl.NumberFormat(locale === 'en' ? 'en-IN' : 'bn-BD'),
    [locale],
  );

  const filteredItems = useMemo(() => {
    return data.items.filter((item) => {
      if (filter === 'received') return item.status === 'received';
      if (filter === 'stored') return item.status === 'stored';
      if (filter === 'partially_disposed') return item.status === 'partially_disposed';
      if (filter === 'sold') return item.status === 'sold';
      if (filter === 'distributed') return item.status === 'distributed';
      if (filter === 'written_off') return item.status === 'written_off';
      if (filter === 'valued') return item.estimatedValue !== null;
      if (filter === 'unvalued') return item.estimatedValue === null;
      return true;
    });
  }, [data.items, filter]);

  function openStoreSheet(item: GoodsItemDto) {
    setStoreTarget(item);
    setStoreLocation(item.location ?? '');
    setStoreNote('');
    setStoreErr(null);
  }

  function applyDisposalResult(res: DisposeGoodsResultData, message: string) {
    const updatedItem = res.item;
    const mv = res.movement;
    setData((prev) => {
      const nextItems = prev.items.map((it) =>
        it.id === updatedItem.id
          ? {
              ...it,
              remainingMilli: updatedItem.remainingMilli,
              bookValue: updatedItem.bookValue,
              status: updatedItem.status,
              movements: [
                {
                  id: mv.id,
                  type: mv.type,
                  quantityMilli: mv.quantityMilli,
                  bookValueOut: mv.bookValueOut,
                  proceeds: mv.proceeds,
                  entryId: mv.entryId,
                  note: mv.note,
                  createdAtIso: mv.createdAt.toISOString(),
                },
                ...it.movements,
              ],
            }
          : it,
      );
      return {
        ...prev,
        items: nextItems,
        summary: {
          ...prev.summary,
          valuedBookTotal: nextItems.reduce((sum, it) => sum + it.bookValue, 0),
          storedCount: nextItems.filter((it) => it.status === 'stored').length,
        },
      };
    });
    setSellTarget(null);
    setDistributeTarget(null);
    setWriteOffTarget(null);
    setBanner(message);
    router.refresh();
  }

  async function handleConfirmStore() {
    if (!storeTarget || storing) return;
    const trimmedLoc = trimText(storeLocation);
    if (trimmedLoc.length < 1) {
      setStoreErr(t('storeSheet.locationRequired'));
      return;
    }

    setStoring(true);
    setStoreErr(null);
    try {
      const res = await storeGoodsItemAction(slug, {
        itemId: storeTarget.id,
        location: trimmedLoc,
        note: trimText(storeNote) || null,
      });
      if (!res.ok) {
        setStoreErr(
          KNOWN_ERRORS.has(res.code) ? tLedgerErr(res.code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR'),
        );
        return;
      }

      const updatedItem = res.data.item;
      const mv = res.data.movement;
      setData((prev) => {
        const nextItems = prev.items.map((it) =>
          it.id === updatedItem.id
            ? {
                ...it,
                status: updatedItem.status,
                location: updatedItem.location,
                movements: [
                  {
                    id: mv.id,
                    type: mv.type,
                    quantityMilli: mv.quantityMilli,
                    bookValueOut: mv.bookValueOut,
                    proceeds: mv.proceeds,
                    entryId: mv.entryId,
                    note: mv.note,
                    createdAtIso: mv.createdAt.toISOString(),
                  },
                  ...it.movements,
                ],
              }
            : it,
        );
        return {
          ...prev,
          items: nextItems,
          summary: {
            ...prev.summary,
            storedCount: nextItems.filter((it) => it.status === 'stored').length,
          },
        };
      });
      setStoreTarget(null);
      setBanner(t('messages.stored'));
      router.refresh();
    } catch {
      setStoreErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setStoring(false);
    }
  }

  const filterTabs: { id: GoodsFilter; label: string }[] = [
    { id: 'all', label: t('filters.all') },
    { id: 'received', label: t('filters.received') },
    { id: 'stored', label: t('filters.stored') },
    { id: 'partially_disposed', label: t('filters.partially_disposed') },
    { id: 'sold', label: t('filters.sold') },
    { id: 'distributed', label: t('filters.distributed') },
    { id: 'written_off', label: t('filters.written_off') },
    { id: 'valued', label: t('filters.valued') },
    { id: 'unvalued', label: t('filters.unvalued') },
  ];

  return (
    <div className="flex flex-col gap-5">
      {!data.writable && (
        <div role="status" data-testid="goods-readonly" className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900">
          {t('readOnlyNotice')}
        </div>
      )}

      {banner && (
        <div role="status" data-testid="goods-success-banner" className="rounded-xl border border-emerald-200 bg-brand-soft p-3.5 text-sm font-medium text-brand">
          {banner}
        </div>
      )}

      {/* Summary cards */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div data-testid="goods-summary-count" className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-medium text-slate-600">{t('summary.totalItems')}</span>
          <span className="text-lg font-semibold tabular-nums text-slate-900">
            {countFmt.format(data.summary.totalItems)}
          </span>
        </div>
        <div data-testid="goods-summary-book" className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-medium text-slate-600">{t('summary.bookValue')}</span>
          <Money
            value={data.summary.valuedBookTotal}
            locale={locale}
            kind="goods"
            kindLabel={tUi('moneyKind.goods')}
            className="text-lg"
          />
        </div>
        <div data-testid="goods-summary-unvalued" className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-medium text-slate-600">{t('summary.unvaluedCount')}</span>
          <span className="text-lg font-semibold tabular-nums text-slate-900">
            {countFmt.format(data.summary.unvaluedCount)}
          </span>
        </div>
      </section>

      {/* Filter pills + Receive action */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label={t('filters.label')} className="flex min-w-0 flex-1 gap-2 overflow-x-auto pb-1">
          {filterTabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`goods-filter-${tab.id}`}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  'inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  active
                    ? 'border-brand bg-brand text-white shadow-xs'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50',
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {data.canReceive && (
          <Button asChild size="lg" className="w-full shrink-0 sm:w-auto">
            <Link href={`/t/${slug}/entry?mode=goods`} data-testid="goods-receive-link">
              <Plus aria-hidden="true" className="size-4" />
              <span>{t('receiveBtn')}</span>
            </Link>
          </Button>
        )}
      </div>

      {/* Register list */}
      {filteredItems.length === 0 ? (
        <EmptyState
          title={data.items.length === 0 ? t('emptyTitle') : t('emptyFiltered')}
          description={data.items.length === 0 ? t('emptyDesc') : undefined}
          icon={<Package aria-hidden="true" className="size-6" />}
          action={
            data.canReceive && data.items.length === 0 ? (
              <Button asChild size="lg">
                <Link href={`/t/${slug}/entry?mode=goods`}>{t('receiveBtn')}</Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul data-testid="goods-list" className="flex flex-col gap-3">
          {filteredItems.map((item) => {
            const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
            const remStr = formatQuantity(item.remainingMilli, locale);
            const origStr = formatQuantity(item.quantityMilli, locale);
            const qtyDisplay =
              item.remainingMilli === item.quantityMilli
                ? `${remStr} ${unitLabel}`
                : t('qtyRemainingOf', { remaining: remStr, total: origStr, unit: unitLabel });
            const fundLabel = displayName({ name: item.fundName, nameBn: item.fundNameBn }, locale);
            const headLabel = displayName({ name: item.headName, nameBn: item.headNameBn }, locale);
            const donorDisplay = item.donorName
              ? `${displayName({ name: item.donorName, nameBn: item.donorNameBn }, locale)}${item.donorCode ? ` (${item.donorCode})` : ''}`
              : item.payerName;
            const hasRemaining = item.remainingMilli > 0;
            const storable =
              data.canStore &&
              hasRemaining &&
              item.status !== 'sold' &&
              item.status !== 'distributed' &&
              item.status !== 'written_off';
            const disposable = data.canDispose && hasRemaining;
            const writeOffable = data.canWriteOff && hasRemaining;
            const hasActions = Boolean(item.receiptId || storable || disposable || writeOffable);

            return (
              <li
                key={item.id}
                data-testid={`goods-item-${item.id}`}
                className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-slate-900">{item.description}</h2>
                      <span
                        data-testid={`goods-status-${item.id}`}
                        className={cn(
                          'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                          statusBadgeClass(item.status),
                        )}
                      >
                        {t(`statuses.${item.status}`)}
                      </span>
                    </div>
                    <p
                      data-testid={`goods-qty-${item.id}`}
                      className="mt-1 text-sm font-semibold tabular-nums text-goods"
                    >
                      {qtyDisplay}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    {item.estimatedValue !== null ? (
                      <div data-testid={`goods-book-value-${item.id}`} className="flex flex-col items-end gap-0.5">
                        <Money
                          value={item.bookValue}
                          locale={locale}
                          kind="goods"
                          kindLabel={tUi('moneyKind.goods')}
                          className="text-base"
                        />
                        {item.bookValue !== item.estimatedValue && (
                          <span className="text-xs tabular-nums text-slate-500">
                            {t('fields.estimatedValue')}: {formatTaka(item.estimatedValue, locale)}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span
                        data-testid={`goods-unvalued-badge-${item.id}`}
                        className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700"
                      >
                        {t('badges.unvalued')}
                      </span>
                    )}
                  </div>
                </div>

                <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-slate-600 sm:grid-cols-3">
                  <div>
                    <dt className="text-slate-500">{t('fields.fund')}</dt>
                    <dd className="font-medium text-slate-800">{fundLabel}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('fields.head')}</dt>
                    <dd className="font-medium text-slate-800">{headLabel}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('fields.date')}</dt>
                    <dd className="font-medium tabular-nums text-slate-800">{item.entryDate}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('fields.originalQty')}</dt>
                    <dd className="font-medium tabular-nums text-slate-800">
                      {origStr} {unitLabel}
                    </dd>
                  </div>
                  {donorDisplay && (
                    <div>
                      <dt className="text-slate-500">{t('fields.donor')}</dt>
                      <dd className="font-medium text-slate-800">{donorDisplay}</dd>
                    </div>
                  )}
                  {item.location && (
                    <div>
                      <dt className="text-slate-500">{t('fields.location')}</dt>
                      <dd
                        data-testid={`goods-location-${item.id}`}
                        className="inline-flex items-center gap-1 font-medium text-slate-800"
                      >
                        <MapPin aria-hidden="true" className="size-3.5 text-brand" />
                        <span>{item.location}</span>
                      </dd>
                    </div>
                  )}
                </dl>

                {item.movements.length > 0 && (
                  <div
                    data-testid={`goods-movements-${item.id}`}
                    className="flex flex-col gap-1.5 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-slate-600">{t('fields.recentMovements')}</span>
                    <ul className="flex flex-col gap-1">
                      {item.movements.slice(0, 4).map((mv) => (
                        <li key={mv.id} className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                          <span className="font-medium">
                            {t(`movementTypes.${mv.type}`)} · {formatQuantity(mv.quantityMilli, locale)} {unitLabel}
                            {mv.note ? ` — ${mv.note}` : ''}
                          </span>
                          {(mv.proceeds > 0 || mv.bookValueOut > 0) && (
                            <span className="tabular-nums text-slate-600">
                              {mv.proceeds > 0 ? formatTaka(mv.proceeds, locale) : formatTaka(mv.bookValueOut, locale)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {hasActions && (
                  <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-2.5">
                    {item.receiptId && (
                      <Button asChild variant="outline" size="default" className="min-h-11">
                        <Link
                          href={`/t/${slug}/receipts/${item.receiptId}`}
                          data-testid={`goods-receipt-link-${item.id}`}
                        >
                          <FileText aria-hidden="true" className="size-4" />
                          <span>{item.receiptNo ?? t('actions.receipt')}</span>
                        </Link>
                      </Button>
                    )}
                    {storable && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="default"
                        data-testid={`goods-store-btn-${item.id}`}
                        onClick={() => openStoreSheet(item)}
                        className="min-h-11"
                      >
                        <Warehouse aria-hidden="true" className="size-4" />
                        <span>{item.location ? t('actions.updateLocation') : t('actions.store')}</span>
                      </Button>
                    )}
                    {disposable && data.paymentMethods.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        data-testid={`goods-sell-btn-${item.id}`}
                        onClick={() => setSellTarget(item)}
                        className="min-h-11"
                      >
                        <Banknote aria-hidden="true" className="size-4" />
                        <span>{t('actions.sell')}</span>
                      </Button>
                    )}
                    {disposable && (
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        data-testid={`goods-distribute-btn-${item.id}`}
                        onClick={() => setDistributeTarget(item)}
                        className="min-h-11"
                      >
                        <HandHeart aria-hidden="true" className="size-4" />
                        <span>{t('actions.distribute')}</span>
                      </Button>
                    )}
                    {writeOffable && (
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        data-testid={`goods-writeoff-btn-${item.id}`}
                        onClick={() => setWriteOffTarget(item)}
                        className="min-h-11 border-rose-200 text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                        <span>{t('actions.writeOff')}</span>
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Store location BottomSheet */}
      <BottomSheet
        open={storeTarget !== null}
        onClose={() => {
          if (!storing) setStoreTarget(null);
        }}
        title={t('storeSheet.title')}
        description={
          storeTarget
            ? `${storeTarget.description} · ${formatQuantity(storeTarget.remainingMilli, locale)} ${displayName(
                { name: storeTarget.unitName, nameBn: storeTarget.unitNameBn },
                locale,
              )}`
            : undefined
        }
        closeLabel={t('storeSheet.close')}
      >
        <div className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={locationInputId} className="text-sm font-medium text-slate-800">
              {t('storeSheet.locationLabel')}
            </label>
            <input
              id={locationInputId}
              data-testid="goods-store-location-input"
              type="text"
              maxLength={200}
              value={storeLocation}
              onChange={(e) => {
                setStoreLocation(e.target.value);
                setStoreErr(null);
              }}
              placeholder={t('storeSheet.locationPlaceholder')}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={noteInputId} className="text-sm font-medium text-slate-800">
              {t('storeSheet.noteLabel')}
            </label>
            <input
              id={noteInputId}
              data-testid="goods-store-note-input"
              type="text"
              maxLength={500}
              value={storeNote}
              onChange={(e) => setStoreNote(e.target.value)}
              placeholder={t('storeSheet.notePlaceholder')}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            />
          </div>

          {storeErr && <ErrorState title={storeErr} />}

          <Button
            type="button"
            size="lg"
            data-testid="goods-store-confirm-btn"
            disabled={storing}
            onClick={handleConfirmStore}
            className="w-full"
          >
            {storing && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
            <span>{storing ? t('storeSheet.saving') : t('storeSheet.confirm')}</span>
          </Button>
        </div>
      </BottomSheet>

      <GoodsDisposalSheets
        slug={slug}
        locale={locale}
        paymentMethods={data.paymentMethods}
        sellTarget={sellTarget}
        distributeTarget={distributeTarget}
        writeOffTarget={writeOffTarget}
        onCloseSell={() => setSellTarget(null)}
        onCloseDistribute={() => setDistributeTarget(null)}
        onCloseWriteOff={() => setWriteOffTarget(null)}
        onSold={(res) => applyDisposalResult(res, t('messages.sold'))}
        onDistributed={(res) => applyDisposalResult(res, t('messages.distributed'))}
        onWrittenOff={(res) => applyDisposalResult(res, t('messages.writtenOff'))}
      />
    </div>
  );
}
