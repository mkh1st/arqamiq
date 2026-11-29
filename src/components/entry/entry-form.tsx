'use client';

import { ArrowDownLeft, ArrowUpRight, Calendar, ChevronDown, Loader2, Lock, Package } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { FundPills, ModeToggle, type EntryMode } from '@/components/fund/fund-pills';
import { StickyActionBar } from '@/components/layout/sticky-action-bar';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { ErrorState } from '@/components/ui/states';
import type { UploadedAttachment } from '@/components/upload/attachment-picker';
import { displayName } from '@/lib/display-name';
import { formatQuantity, parseQuantitySafe } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import type { DonorDto } from '@/server/donors/service';
import { postEntryAction } from '@/server/ledger/actions';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import { receiveGoodsAction } from '@/server/ledger/goods-actions';
import type { EntryFormOptions } from '@/server/reports/entry-options';
import { ChipGrid } from './chip-grid';
import { filterHeadsForFund, filterSubtypesForHead, newIdempotencyKey, parseAmountSafe } from './entry-helpers';
import type { EntryReceiptSummary } from './entry-receipt-card';

function LoadingEntrySection() {
  const t = useTranslations('ui');
  return <p role="status" className="text-sm text-slate-600">{t('loading')}</p>;
}

const AttachmentPicker = dynamic(() => import('@/components/upload/attachment-picker').then((m) => m.AttachmentPicker), {
  loading: LoadingEntrySection,
});
const DonorCombobox = dynamic(() => import('./donor-combobox').then((m) => m.DonorCombobox), {
  loading: LoadingEntrySection,
});
const EntryReceiptCard = dynamic(() => import('./entry-receipt-card').then((m) => m.EntryReceiptCard), {
  loading: LoadingEntrySection,
});
const BottomSheet = dynamic(() => import('@/components/layout/bottom-sheet').then((m) => m.BottomSheet), {
  loading: LoadingEntrySection,
});

const KNOWN_LEDGER_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);
const QUICK_AMOUNTS = [100, 500, 1000, 5000] as const;

/**
 * 3-step income/expense and in-kind goods receive flow (CONTEXT §8):
 * 1. FundPills + Cash/Goods ModeToggle + Income/Expense toggle
 * 2. ChipGrid Heads -> Sub-types + Cash keypad OR Goods item/qty/unit/optional value/location
 * 3. Confirm BottomSheet -> postEntryAction / receiveGoodsAction -> Receipt card
 */
export function EntryForm({
  options,
  initialMode = 'money',
}: {
  options: EntryFormOptions;
  initialMode?: EntryMode;
}) {
  const t = useTranslations('entry');
  const tRcpt = useTranslations('receipt');
  const tLedgerErr = useTranslations('errors.ledger');
  const tUi = useTranslations('ui');

  const amountInputId = useId();
  const dateInputId = useId();
  const memoInputId = useId();
  const goodsDescInputId = useId();
  const goodsQtyInputId = useId();
  const goodsUnitSelectId = useId();
  const goodsEstInputId = useId();
  const goodsLocationInputId = useId();

  const [mode, setMode] = useState<EntryMode>(initialMode);
  const [kind, setKind] = useState<'income' | 'expense'>('income');
  const [fundId, setFundId] = useState<string>(() => options.funds[0]?.id ?? '');

  const effectiveKind: 'income' | 'expense' = mode === 'goods' ? 'income' : kind;

  const availableHeads = useMemo(
    () => filterHeadsForFund(options.heads, effectiveKind, fundId),
    [options.heads, effectiveKind, fundId],
  );
  const [headId, setHeadId] = useState<string>(() => availableHeads[0]?.id ?? '');
  const resolvedHeadId = useMemo(
    () => (availableHeads.some((h) => h.id === headId) ? headId : (availableHeads[0]?.id ?? '')),
    [availableHeads, headId],
  );

  const availableSubtypes = useMemo(
    () => filterSubtypesForHead(options.subtypes, resolvedHeadId),
    [options.subtypes, resolvedHeadId],
  );
  const [subtypeId, setSubtypeId] = useState<string | null>(null);
  const resolvedSubtypeId = useMemo(
    () => (subtypeId && availableSubtypes.some((s) => s.id === subtypeId) ? subtypeId : null),
    [availableSubtypes, subtypeId],
  );

  const [paymentMethodId, setPaymentMethodId] = useState<string>(() => options.paymentMethods[0]?.id ?? '');
  const [amountRaw, setAmountRaw] = useState('');
  const [entryDate, setEntryDate] = useState(options.today);
  const [selectedDonor, setSelectedDonor] = useState<DonorDto | null>(null);
  const [payerName, setPayerName] = useState('');
  const [memo, setMemo] = useState('');
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Goods receive fields
  const [goodsDescription, setGoodsDescription] = useState('');
  const [goodsQuantityRaw, setGoodsQuantityRaw] = useState('');
  const [goodsUnitId, setGoodsUnitId] = useState<string>(() => options.goodsUnits[0]?.id ?? '');
  const [goodsEstimatedRaw, setGoodsEstimatedRaw] = useState('');
  const [goodsLocation, setGoodsLocation] = useState('');

  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<EntryReceiptSummary | null>(null);

  const parsedAmount = useMemo(() => parseAmountSafe(amountRaw), [amountRaw]);
  const amountPoisha = parsedAmount.poisha;

  const parsedQty = useMemo(() => parseQuantitySafe(goodsQuantityRaw), [goodsQuantityRaw]);
  const goodsQtyMilli = parsedQty.milli;
  const parsedEstimated = useMemo(() => parseAmountSafe(goodsEstimatedRaw), [goodsEstimatedRaw]);
  const goodsEstimatedPoisha = parsedEstimated.poisha;

  const needsVoucher =
    mode === 'money' &&
    kind === 'expense' &&
    amountPoisha !== null &&
    amountPoisha >= options.voucherRequiredAbove;

  const selectedFund = options.funds.find((f) => f.id === fundId);
  const selectedHead = availableHeads.find((h) => h.id === resolvedHeadId);
  const selectedSubtype = availableSubtypes.find((s) => s.id === resolvedSubtypeId);
  const selectedMethod = options.paymentMethods.find((pm) => pm.id === paymentMethodId);
  const selectedUnit = options.goodsUnits.find((u) => u.id === goodsUnitId) ?? options.goodsUnits[0];

  function mapServerError(code: LedgerErrorCode): string {
    return KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code) : tLedgerErr('SERVER_ERROR');
  }

  function handleSelectMode(nextMode: EntryMode) {
    setMode(nextMode);
    setFormErr(null);
    setServerErr(null);
  }

  function handleSelectKind(next: 'income' | 'expense') {
    if (next === 'expense' && !options.canExpense) return;
    setKind(next);
    setSubtypeId(null);
    setFormErr(null);
    setServerErr(null);
  }

  function handleSelectFund(nextFundId: string) {
    setFundId(nextFundId);
    setSubtypeId(null);
    setFormErr(null);
  }

  function handleSelectHead(nextHeadId: string) {
    setHeadId(nextHeadId);
    setSubtypeId(null);
    setFormErr(null);
  }

  function handleReviewClick() {
    setFormErr(null);
    setServerErr(null);
    if (!options.writable) return;

    if (!resolvedHeadId) {
      setFormErr(t('noHeads'));
      return;
    }

    if (mode === 'goods') {
      if (trimText(goodsDescription).length < 1) {
        setFormErr(t('goodsErrors.descriptionRequired'));
        return;
      }
      if (!selectedUnit) {
        setFormErr(t('goodsErrors.unitRequired'));
        return;
      }
      if (parsedQty.error) {
        setFormErr(t(`quantityErrors.${parsedQty.error}`));
        return;
      }
      if (goodsQtyMilli === null) {
        setFormErr(t('quantityErrors.required'));
        return;
      }
      if (goodsEstimatedRaw.trim() !== '' && parsedEstimated.error) {
        setFormErr(t(`amountErrors.${parsedEstimated.error}`));
        return;
      }
      setConfirmOpen(true);
      return;
    }

    if (parsedAmount.error) {
      setFormErr(t(`amountErrors.${parsedAmount.error}`));
      return;
    }
    if (amountPoisha === null) {
      setFormErr(t('amountErrors.required'));
      return;
    }
    if (needsVoucher && attachments.length === 0) {
      setFormErr(t('voucherRequiredError'));
      return;
    }
    setConfirmOpen(true);
  }

  async function handleConfirmSubmit() {
    if (submitting || !selectedFund || !selectedHead) return;

    if (mode === 'goods') {
      if (goodsQtyMilli === null || !selectedUnit) return;
      setSubmitting(true);
      setServerErr(null);

      const trimmedLoc = trimText(goodsLocation);
      const payload = {
        fundId: selectedFund.id,
        headId: selectedHead.id,
        subtypeId: resolvedSubtypeId,
        description: trimText(goodsDescription),
        unitId: selectedUnit.id,
        quantityMilli: goodsQtyMilli,
        estimatedValue: goodsEstimatedPoisha,
        location: trimmedLoc.length > 0 ? trimmedLoc : null,
        donorId: selectedDonor?.id ?? null,
        payerName: selectedDonor ? null : trimText(payerName) || null,
        entryDate: options.isCollector ? options.today : entryDate,
        memo: trimText(memo) || null,
        attachments: [],
        idempotencyKey,
      };

      try {
        const res = await receiveGoodsAction(options.slug, payload);
        if (!res.ok) {
          setServerErr(mapServerError(res.code));
          return;
        }

        const payerSummary = selectedDonor
          ? `${displayName({ name: selectedDonor.name, nameBn: selectedDonor.nameBn }, options.locale)} (${selectedDonor.donorCode})`
          : res.data.entry.payerName;

        const unitLabel = displayName(
          { name: res.data.unit.name, nameBn: res.data.unit.nameBn },
          options.locale,
        );
        const qtyDisplay = `${formatQuantity(res.data.item.quantityMilli, options.locale)} ${unitLabel}`;

        setConfirmOpen(false);
        setReceipt({
          slug: options.slug,
          locale: options.locale,
          type: 'goods_receipt',
          amount: res.data.entry.amount,
          entryId: res.data.entry.id,
          receiptId: res.data.receipt.id,
          receiptNo: res.data.receipt.receiptNo,
          entryDate: res.data.entry.entryDate,
          fundLabel: displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, options.locale),
          headLabel: displayName({ name: selectedHead.name, nameBn: selectedHead.nameBn }, options.locale),
          subtypeLabel: selectedSubtype
            ? displayName({ name: selectedSubtype.name, nameBn: selectedSubtype.nameBn }, options.locale)
            : null,
          methodLabel: null,
          payerName: payerSummary,
          replay: res.data.replay,
          goods: {
            description: res.data.item.description,
            quantityDisplay: qtyDisplay,
            isValued: res.data.item.estimatedValue !== null && res.data.item.estimatedValue > 0,
            location: res.data.item.location,
          },
        });
      } catch {
        setServerErr(tLedgerErr('SERVER_ERROR'));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (amountPoisha === null || !selectedMethod) return;
    setSubmitting(true);
    setServerErr(null);

    const payload =
      kind === 'income'
        ? {
            type: 'income' as const,
            fundId: selectedFund.id,
            headId: selectedHead.id,
            subtypeId: resolvedSubtypeId,
            paymentMethodId: selectedMethod.id,
            amount: amountPoisha,
            entryDate: options.isCollector ? options.today : entryDate,
            donorId: selectedDonor?.id ?? null,
            payerName: selectedDonor ? null : payerName.trim() || null,
            memo: memo.trim() || null,
            attachments,
            idempotencyKey,
          }
        : {
            type: 'expense' as const,
            fundId: selectedFund.id,
            headId: selectedHead.id,
            subtypeId: resolvedSubtypeId,
            paymentMethodId: selectedMethod.id,
            amount: amountPoisha,
            entryDate: options.isCollector ? options.today : entryDate,
            memo: memo.trim() || null,
            attachments,
            idempotencyKey,
          };

    try {
      const res = await postEntryAction(options.slug, payload);
      if (!res.ok) {
        setServerErr(mapServerError(res.code));
        return;
      }

      const payerSummary =
        kind === 'income'
          ? selectedDonor
            ? `${displayName({ name: selectedDonor.name, nameBn: selectedDonor.nameBn }, options.locale)} (${selectedDonor.donorCode})`
            : res.data.entry.payerName
          : null;

      setConfirmOpen(false);
      setReceipt({
        slug: options.slug,
        locale: options.locale,
        type: kind,
        amount: res.data.entry.amount,
        entryId: res.data.entry.id,
        receiptId: res.data.receipt?.id ?? null,
        receiptNo: res.data.receipt?.receiptNo ?? null,
        entryDate: res.data.entry.entryDate,
        fundLabel: displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, options.locale),
        headLabel: displayName({ name: selectedHead.name, nameBn: selectedHead.nameBn }, options.locale),
        subtypeLabel: selectedSubtype
          ? displayName({ name: selectedSubtype.name, nameBn: selectedSubtype.nameBn }, options.locale)
          : null,
        methodLabel: selectedMethod.label,
        payerName: payerSummary,
        replay: res.data.replay,
      });
    } catch {
      setServerErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setSubmitting(false);
    }
  }

  function handleAnotherEntry() {
    // Preserves mode, fundId, kind, headId, subtypeId, paymentMethodId, goodsUnitId; generates fresh key!
    setAmountRaw('');
    setGoodsDescription('');
    setGoodsQuantityRaw('');
    setGoodsEstimatedRaw('');
    setGoodsLocation('');
    setSelectedDonor(null);
    setPayerName('');
    setMemo('');
    setAttachments([]);
    setFormErr(null);
    setServerErr(null);
    setConfirmOpen(false);
    setIdempotencyKey(newIdempotencyKey());
    setReceipt(null);
  }

  if (receipt) {
    return <EntryReceiptCard summary={receipt} onAnother={handleAnotherEntry} />;
  }

  const thresholdFormatted = formatTaka(options.voucherRequiredAbove, options.locale);
  const goodsConfirmQtyDisplay =
    goodsQtyMilli !== null && selectedUnit
      ? `${formatQuantity(goodsQtyMilli, options.locale)} ${displayName(
          { name: selectedUnit.name, nameBn: selectedUnit.nameBn },
          options.locale,
        )}`
      : '';

  return (
    <div className="flex flex-col gap-5">
      {!options.writable && (
        <div role="status" data-testid="entry-readonly" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {t('readOnlyNotice')}
        </div>
      )}

      {/* Step 1: Fund pills, Cash/Goods toggle, Income/Expense control */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-slate-600">{t('step1Title')}</h2>
        <FundPills
          funds={options.funds}
          value={fundId}
          onChange={handleSelectFund}
          locale={options.locale}
        />

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <ModeToggle value={mode} onChange={handleSelectMode} />

          {mode === 'goods' ? (
            <div
              data-testid="entry-goods-mode-badge"
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-accent-soft px-3 text-sm font-semibold text-goods"
            >
              <Package aria-hidden="true" className="size-4" />
              <span>{t('types.goodsReceive')}</span>
            </div>
          ) : options.canExpense ? (
            <div
              role="radiogroup"
              aria-label={t('typeLabel')}
              data-testid="entry-type-toggle"
              className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1"
            >
              <button
                type="button"
                role="radio"
                aria-checked={kind === 'income'}
                data-testid="entry-type-income"
                onClick={() => handleSelectKind('income')}
                className={cn(
                  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  kind === 'income' ? 'bg-income text-white shadow-xs' : 'text-slate-700 hover:text-slate-900',
                )}
              >
                <ArrowDownLeft aria-hidden="true" className="size-4" />
                <span>{t('types.income')}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={kind === 'expense'}
                data-testid="entry-type-expense"
                onClick={() => handleSelectKind('expense')}
                className={cn(
                  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  kind === 'expense' ? 'bg-expense text-white shadow-xs' : 'text-slate-700 hover:text-slate-900',
                )}
              >
                <ArrowUpRight aria-hidden="true" className="size-4" />
                <span>{t('types.expense')}</span>
              </button>
            </div>
          ) : (
            <div data-testid="entry-type-locked" className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-brand-soft px-3 text-sm font-semibold text-brand">
              <ArrowDownLeft aria-hidden="true" className="size-4" />
              <span>{t('types.income')}</span>
            </div>
          )}
        </div>
      </section>

      {/* Step 2: Head -> Sub-type + Cash OR Goods fields */}
      <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-slate-600">
          {mode === 'goods' ? t('goodsStep2Title') : t('step2Title')}
        </h2>

        <ChipGrid
          items={availableHeads}
          value={resolvedHeadId}
          onChange={handleSelectHead}
          locale={options.locale}
          label={t('headLabel')}
          searchPlaceholder={t('searchChipPlaceholder')}
          emptyText={t('noHeads')}
          testIdPrefix="head-chip"
        />

        {availableSubtypes.length > 0 && (
          <ChipGrid
            items={availableSubtypes}
            value={resolvedSubtypeId}
            onChange={(id) => setSubtypeId((cur) => (cur === id ? null : id))}
            locale={options.locale}
            label={t('subtypeLabel')}
            searchPlaceholder={t('searchChipPlaceholder')}
            testIdPrefix="subtype-chip"
          />
        )}

        {mode === 'goods' ? (
          <div data-testid="goods-receive-panel" className="flex flex-col gap-4">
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
                onChange={(e) => {
                  setGoodsDescription(e.target.value);
                  setFormErr(null);
                }}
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
                  onChange={(e) => {
                    setGoodsQuantityRaw(e.target.value);
                    setFormErr(null);
                  }}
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
                  value={selectedUnit?.id ?? ''}
                  onChange={(e) => {
                    setGoodsUnitId(e.target.value);
                    setFormErr(null);
                  }}
                  className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  {options.goodsUnits.map((u) => (
                    <option key={u.id} value={u.id}>
                      {displayName({ name: u.name, nameBn: u.nameBn }, options.locale)}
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
                onChange={(e) => {
                  setGoodsEstimatedRaw(e.target.value);
                  setFormErr(null);
                }}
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
                onChange={(e) => {
                  setGoodsLocation(e.target.value);
                  setFormErr(null);
                }}
                placeholder={t('goodsLocationPlaceholder')}
                className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <label htmlFor={amountInputId} className="text-sm font-medium text-slate-800">
                {t('amountLabel')}
              </label>
              <input
                id={amountInputId}
                data-testid="entry-amount-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amountRaw}
                onChange={(e) => {
                  setAmountRaw(e.target.value);
                  setFormErr(null);
                }}
                placeholder={t('amountPlaceholder')}
                className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-lg font-semibold tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
              <div className="flex flex-wrap gap-2">
                {QUICK_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    data-testid={`quick-amount-${amt}`}
                    onClick={() => {
                      setAmountRaw(String(amt));
                      setFormErr(null);
                    }}
                    className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-semibold tabular-nums text-slate-800 active:scale-[0.98] active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  >
                    {formatTaka(amt * 100, options.locale).replace(/\.00$|\.০০$/, '')}
                  </button>
                ))}
              </div>
            </div>

            {options.paymentMethods.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-slate-800">{t('paymentMethodLabel')}</span>
                <div role="radiogroup" aria-label={t('paymentMethodLabel')} className="flex flex-wrap gap-2">
                  {options.paymentMethods.map((pm) => {
                    const selected = pm.id === paymentMethodId;
                    return (
                      <button
                        key={pm.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`pm-chip-${pm.type}`}
                        onClick={() => setPaymentMethodId(pm.id)}
                        className={cn(
                          'inline-flex min-h-11 items-center rounded-xl border px-3.5 text-sm font-medium active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                          selected
                            ? 'border-brand bg-brand-soft font-semibold text-brand'
                            : 'border-slate-300 bg-white text-slate-800',
                        )}
                      >
                        {pm.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Expense voucher upload section shown prominently on expense */}
            {kind === 'expense' && (
              <div data-testid="entry-voucher-box" className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <span className="text-sm font-semibold text-slate-900">{t('voucherSection')}</span>
                <p
                  data-testid="voucher-threshold-hint"
                  className={cn('text-sm', needsVoucher && attachments.length === 0 ? 'font-medium text-expense' : 'text-slate-600')}
                >
                  {t('voucherRequiredHint', { threshold: thresholdFormatted })}
                </p>
                <AttachmentPicker
                  slug={options.slug}
                  disabled={!options.writable}
                  onUploaded={async (uploaded) => {
                    setAttachments((prev) => [...prev, ...uploaded]);
                    setFormErr(null);
                  }}
                />
              </div>
            )}
          </>
        )}
      </section>

      {/* Expandable extra details: date, payer name, memo */}
      <section className="rounded-2xl border border-slate-200 bg-white">
        <button
          type="button"
          aria-expanded={detailsOpen}
          data-testid="entry-details-toggle"
          onClick={() => setDetailsOpen((o) => !o)}
          className="flex min-h-12 w-full items-center justify-between px-4 text-left text-sm font-medium text-slate-800 active:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
        >
          <span>{t('detailsToggle')}</span>
          <ChevronDown aria-hidden="true" className={cn('size-5 text-slate-500 transition-transform', detailsOpen && 'rotate-180')} />
        </button>
        {detailsOpen && (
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

            {effectiveKind === 'income' && (
              <DonorCombobox
                slug={options.slug}
                locale={options.locale}
                writable={options.writable}
                canIssuePin={options.canIssuePin}
                selectedDonor={selectedDonor}
                payerName={payerName}
                onSelectDonor={setSelectedDonor}
                onPayerNameChange={setPayerName}
              />
            )}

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
        )}
      </section>

      {formErr && <ErrorState title={formErr} />}

      <StickyActionBar>
        <Button
          type="button"
          size="lg"
          data-testid="entry-review-btn"
          disabled={!options.writable || availableHeads.length === 0}
          onClick={handleReviewClick}
          className="w-full"
        >
          {t('reviewSubmit')}
        </Button>
      </StickyActionBar>

      {confirmOpen && <BottomSheet
        open
        onClose={() => {
          if (!submitting) setConfirmOpen(false);
        }}
        title={mode === 'goods' ? t('goodsConfirmTitle') : t('confirmTitle')}
        description={mode === 'goods' ? t('goodsConfirmDesc') : t('confirmDesc')}
        closeLabel={t('closeConfirm')}
      >
        <div className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col items-center gap-1 rounded-xl bg-slate-50 px-4 py-3 text-center">
            {mode === 'goods' ? (
              <>
                <span data-testid="confirm-goods-summary" className="text-base font-bold text-goods">
                  {trimText(goodsDescription)} · {goodsConfirmQtyDisplay}
                </span>
                {goodsEstimatedPoisha !== null ? (
                  <Money
                    value={goodsEstimatedPoisha}
                    locale={options.locale}
                    kind="goods"
                    kindLabel={tUi('moneyKind.goods')}
                    className="text-xl"
                  />
                ) : (
                  <span className="text-xs font-medium text-slate-600">{t('receipt.unvaluedNote')}</span>
                )}
              </>
            ) : (
              amountPoisha !== null && (
                <Money
                  value={amountPoisha}
                  locale={options.locale}
                  kind={kind}
                  kindLabel={tUi(`moneyKind.${kind}`)}
                  className="text-2xl"
                />
              )
            )}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-slate-500">{t('confirmFields.fund')}</dt>
            <dd className="text-right font-medium text-slate-900">
              {selectedFund ? displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, options.locale) : '—'}
            </dd>
            <dt className="text-slate-500">{t('confirmFields.type')}</dt>
            <dd className="text-right font-medium text-slate-900">
              {mode === 'goods' ? t('types.goodsReceive') : t(`types.${kind}`)}
            </dd>
            <dt className="text-slate-500">{t('confirmFields.head')}</dt>
            <dd className="text-right font-medium text-slate-900">
              {selectedHead ? displayName({ name: selectedHead.name, nameBn: selectedHead.nameBn }, options.locale) : '—'}
              {selectedSubtype ? ` · ${displayName({ name: selectedSubtype.name, nameBn: selectedSubtype.nameBn }, options.locale)}` : ''}
            </dd>
            {mode === 'goods' ? (
              <>
                <dt className="text-slate-500">{tRcpt('labels.goodsItem')}</dt>
                <dd className="text-right font-medium text-slate-900">{trimText(goodsDescription)}</dd>
                <dt className="text-slate-500">{tRcpt('labels.goodsQuantity')}</dt>
                <dd className="text-right font-medium tabular-nums text-slate-900">{goodsConfirmQtyDisplay}</dd>
                {trimText(goodsLocation) && (
                  <>
                    <dt className="text-slate-500">{tRcpt('labels.location')}</dt>
                    <dd className="text-right font-medium text-slate-900">{trimText(goodsLocation)}</dd>
                  </>
                )}
              </>
            ) : (
              <>
                <dt className="text-slate-500">{t('confirmFields.method')}</dt>
                <dd className="text-right font-medium text-slate-900">{selectedMethod?.label ?? '—'}</dd>
              </>
            )}
            <dt className="text-slate-500">{t('confirmFields.date')}</dt>
            <dd className="text-right font-medium tabular-nums text-slate-900">
              {options.isCollector ? options.today : entryDate}
            </dd>
            {effectiveKind === 'income' && (selectedDonor || payerName.trim()) && (
              <>
                <dt className="text-slate-500">{t('confirmFields.payer')}</dt>
                <dd className="text-right font-medium text-slate-900">
                  {selectedDonor
                    ? `${displayName({ name: selectedDonor.name, nameBn: selectedDonor.nameBn }, options.locale)} (${selectedDonor.donorCode})`
                    : payerName.trim()}
                </dd>
              </>
            )}
            {mode === 'money' && attachments.length > 0 && (
              <>
                <dt className="text-slate-500">{t('confirmFields.attachments')}</dt>
                <dd className="text-right font-medium tabular-nums text-slate-900">{attachments.length}</dd>
              </>
            )}
          </dl>

          {serverErr && <ErrorState title={serverErr} />}

          <Button
            type="button"
            size="lg"
            data-testid="entry-confirm-btn"
            disabled={submitting}
            onClick={handleConfirmSubmit}
            className="w-full"
          >
            {submitting && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
            <span>{submitting ? t('saving') : t('confirmAction')}</span>
          </Button>
        </div>
      </BottomSheet>}
    </div>
  );
}
