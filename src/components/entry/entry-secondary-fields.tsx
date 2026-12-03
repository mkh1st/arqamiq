'use client';

import { Calendar, Lock } from 'lucide-react';
import { useId, useSyncExternalStore, type ReactNode } from 'react';
import { displayName } from '@/lib/display-name';
import type { EntryFormOptions, EntryPaymentMethodOption, GoodsUnitOption } from '@/server/reports/entry-options';
import type { EntryLabelKey } from './entry-form-labels';

const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

export function GoodsFields({
  units, locale, goodsDescription, goodsQuantityRaw, unitId, goodsEstimatedRaw, goodsLocation,
  setGoodsDescription, setGoodsQuantityRaw, setGoodsUnitId, setGoodsEstimatedRaw, setGoodsLocation, t,
}: {
  units: readonly GoodsUnitOption[];
  locale: 'bn' | 'en';
  goodsDescription: string;
  goodsQuantityRaw: string;
  unitId: string;
  goodsEstimatedRaw: string;
  goodsLocation: string;
  setGoodsDescription(value: string): void;
  setGoodsQuantityRaw(value: string): void;
  setGoodsUnitId(value: string): void;
  setGoodsEstimatedRaw(value: string): void;
  setGoodsLocation(value: string): void;
  t(key: EntryLabelKey): string;
}) {
  const goodsDescInputId = useId();
  const goodsQtyInputId = useId();
  const goodsUnitSelectId = useId();
  const goodsEstInputId = useId();
  const goodsLocationInputId = useId();
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);

  return (
    <fieldset disabled={!hydrated} data-testid="goods-receive-panel" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={goodsDescInputId} className="text-sm font-medium text-slate-800">
          {t('goodsDescriptionLabel')}
        </label>
        <input
          id={goodsDescInputId}
          data-testid="goods-description-input"
          type="text"
          maxLength={200}
          value={goodsDescription}
          onChange={(e) => setGoodsDescription(e.target.value)}
          placeholder={t('goodsDescriptionPlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={goodsQtyInputId} className="text-sm font-medium text-slate-800">
            {t('goodsQuantityLabel')}
          </label>
          <input
            id={goodsQtyInputId}
            data-testid="goods-quantity-input"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={goodsQuantityRaw}
            onChange={(e) => setGoodsQuantityRaw(e.target.value)}
            placeholder={t('goodsQuantityPlaceholder')}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base font-semibold tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={goodsUnitSelectId} className="text-sm font-medium text-slate-800">
            {t('goodsUnitLabel')}
          </label>
          <select
            id={goodsUnitSelectId}
            data-testid="goods-unit-select"
            value={unitId}
            onChange={(e) => setGoodsUnitId(e.target.value)}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {displayName({ name: u.name, nameBn: u.nameBn }, locale)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={goodsEstInputId} className="text-sm font-medium text-slate-800">
          {t('goodsEstimatedValueLabel')}
        </label>
        <input
          id={goodsEstInputId}
          data-testid="goods-estimated-value-input"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={goodsEstimatedRaw}
          onChange={(e) => setGoodsEstimatedRaw(e.target.value)}
          placeholder={t('goodsEstimatedValuePlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base font-semibold tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
        <p className="text-xs text-slate-600">{t('goodsEstimatedValueHint')}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={goodsLocationInputId} className="text-sm font-medium text-slate-800">
          {t('goodsLocationLabel')}
        </label>
        <input
          id={goodsLocationInputId}
          data-testid="goods-location-input"
          type="text"
          maxLength={200}
          value={goodsLocation}
          onChange={(e) => setGoodsLocation(e.target.value)}
          placeholder={t('goodsLocationPlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>
    </fieldset>
  );
}

export function EntryDetails({ options, entryDate, memo, setEntryDate, setMemo, t, children }: {
  options: Pick<EntryFormOptions, 'isCollector' | 'today' | 'minDate'>;
  entryDate: string;
  memo: string;
  setEntryDate(value: string): void;
  setMemo(value: string): void;
  t(key: EntryLabelKey): string;
  children: ReactNode;
}) {
  const dateInputId = useId();
  const memoInputId = useId();
  return (
    <div className="flex flex-col gap-4 border-t border-slate-100 p-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={dateInputId} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
          <Calendar aria-hidden="true" className="size-4 text-slate-500" />
          <span>{t('dateLabel')}</span>
        </label>
        {options.isCollector ? (
          <div
            data-testid="entry-date-locked"
            className="flex min-h-12 items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-base font-medium tabular-nums text-slate-700"
          >
            <span>{options.today}</span>
            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
              <Lock aria-hidden="true" className="size-3.5" />
              {t('dateLockedToday')}
            </span>
          </div>
        ) : (
          <input
            id={dateInputId}
            data-testid="entry-date-input"
            type="date"
            value={entryDate}
            min={options.minDate}
            max={options.today}
            onChange={(e) => setEntryDate(e.target.value)}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          />
        )}
      </div>

      {children}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={memoInputId} className="text-sm font-medium text-slate-800">
          {t('memoLabel')}
        </label>
        <input
          id={memoInputId}
          type="text"
          maxLength={500}
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder={t('memoPlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>
    </div>
  );
}

export function EntryVoucher({ title, threshold, required, children }: {
  title: string;
  threshold?: string;
  required: boolean;
  children: ReactNode;
}) {
  return (
    <div data-testid="entry-voucher-box" className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
      <span className="text-sm font-semibold text-slate-900">{title}</span>
      {threshold && <p
        data-testid="voucher-threshold-hint"
        className={required ? 'text-sm font-medium text-expense' : 'text-sm text-slate-600'}
      >
        {threshold}
      </p>}
      {children}
    </div>
  );
}

export function EntryPaymentMethods({ methods, label, paymentMethodId, setPaymentMethodId }: {
  methods: readonly EntryPaymentMethodOption[];
  label: string;
  paymentMethodId: string;
  setPaymentMethodId(id: string): void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-slate-800">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
        {methods.map((pm) => {
          const selected = pm.id === paymentMethodId;
          return (
            <button
              key={pm.id}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`pm-chip-${pm.type}`}
              onClick={() => setPaymentMethodId(pm.id)}
              className={[
                'inline-flex min-h-11 items-center rounded-xl border px-3.5 text-sm active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                selected
                  ? 'border-brand bg-brand-soft font-semibold text-brand'
                  : 'border-slate-300 bg-white font-medium text-slate-800',
              ].join(' ')}
            >
              {pm.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
