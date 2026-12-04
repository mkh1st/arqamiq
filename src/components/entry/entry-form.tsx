'use client';

import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronDown, Package } from 'lucide-react';
import { lazy, Suspense, useId, useMemo, useState, type ReactNode } from 'react';
import { LocalizedFundPills, LocalizedModeToggle, type EntryMode } from '@/components/fund/fund-pills-controls';
import { StickyActionBar } from '@/components/layout/sticky-action-bar';
import type { UploadedAttachment } from '@/components/upload/attachment-picker';
import { displayName } from '@/lib/display-name';
import { formatQuantity, parseQuantitySafe } from '@/lib/goods';
import { trimText } from '@/lib/text';
import type { DonorDto } from '@/server/donors/service';
import { postEntryAction } from '@/server/ledger/actions';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';
import { receiveGoodsAction } from '@/server/ledger/goods-actions';
import type { EntryFormOptions } from '@/server/reports/entry-options';
import { ChipGrid } from './chip-grid';
import { filterHeadsForFund, filterSubtypesForHead, newIdempotencyKey, parseAmountSafe } from './entry-helpers';
import type { EntryFormLabels, EntryLabelKey } from './entry-form-labels';
import type { EntryReceiptSummary } from './entry-receipt-card';

const AttachmentPicker = lazy(() => import('@/components/upload/attachment-picker').then((m) => ({ default: m.AttachmentPicker })));
const DonorCombobox = lazy(() => import('./donor-combobox').then((m) => ({ default: m.DonorCombobox })));
const EntryReceiptCard = lazy(() => import('./entry-receipt-card').then((m) => ({ default: m.EntryReceiptCard })));
const EntryConfirmation = lazy(() => import('./entry-confirmation').then((m) => ({ default: m.EntryConfirmation })));
const EntryLocale = lazy(() => import('./entry-locale').then((m) => ({ default: m.EntryLocale })));
const GoodsFields = lazy(() => import('./entry-secondary-fields').then((m) => ({ default: m.GoodsFields })));
const EntryDetails = lazy(() => import('./entry-secondary-fields').then((m) => ({ default: m.EntryDetails })));
const EntryVoucher = lazy(() => import('./entry-secondary-fields').then((m) => ({ default: m.EntryVoucher })));
const EntryPaymentMethods = lazy(() => import('./entry-secondary-fields').then((m) => ({ default: m.EntryPaymentMethods })));

/**
 * 3-step income/expense and in-kind goods receive flow (CONTEXT §8):
 * 1. FundPills + Cash/Goods ModeToggle + Income/Expense toggle
 * 2. ChipGrid Heads -> Sub-types + Cash keypad OR Goods item/qty/unit/optional value/location
 * 3. Confirm BottomSheet -> postEntryAction / receiveGoodsAction -> Receipt card
 */
export function EntryForm({
  options,
  labels,
  initialMode = 'money',
}: {
  options: EntryFormOptions;
  labels: EntryFormLabels;
  initialMode?: EntryMode;
}) {
  const t = (key: EntryLabelKey) => labels.text[key];

  const amountInputId = useId();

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
  const [slipNumber, setSlipNumber] = useState('');
  const [memo, setMemo] = useState('');
  const [uploading, setUploading] = useState(false);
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
    return Object.hasOwn(labels.ledgerErrors, code) ? labels.ledgerErrors[code] : labels.ledgerErrors.SERVER_ERROR;
  }

  function handleSelectMode(nextMode: EntryMode) {
    if (nextMode !== mode) {
      setAttachments([]);
      setUploading(false);
    }
    setMode(nextMode);
    setFormErr(null);
    setServerErr(null);
  }

  function handleSelectKind(next: 'income' | 'expense') {
    if (next === 'expense' && !options.canExpense) return;
    setKind(next);
    if (next !== kind) {
      setAttachments([]);
      setUploading(false);
    }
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
    if (uploading) return;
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
        slipNumber: trimText(slipNumber) || null,
        attachments,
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
        setServerErr(labels.ledgerErrors.SERVER_ERROR);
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
            slipNumber: trimText(slipNumber) || null,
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
      setServerErr(labels.ledgerErrors.SERVER_ERROR);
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
    setSlipNumber('');
    setAttachments([]);
    setFormErr(null);
    setServerErr(null);
    setConfirmOpen(false);
    setIdempotencyKey(newIdempotencyKey());
    setReceipt(null);
  }

  const loading = <p role="status" className="text-sm text-slate-600">{labels.loading}</p>;

  function localized(children: ReactNode) {
    return (
      <Suspense fallback={loading}>
        <EntryLocale locale={options.locale} messages={labels.optionalMessages}>{children}</EntryLocale>
      </Suspense>
    );
  }

  if (receipt) {
    return localized(<EntryReceiptCard summary={receipt} onAnother={handleAnotherEntry} />);
  }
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
        <LocalizedFundPills
          compact
          fundLabel={labels.fundLabel}
          restrictedLabel={labels.restrictedLabel}
          funds={options.funds}
          value={fundId}
          onChange={handleSelectFund}
          locale={options.locale}
        />

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <LocalizedModeToggle
            compact
            value={mode}
            onChange={handleSelectMode}
            modeLabel={labels.modeLabel}
            moneyLabel={labels.moneyLabel}
            goodsLabel={labels.goodsLabel}
          />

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
                className={[
                  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  kind === 'income' ? 'bg-income text-white shadow-xs' : 'text-slate-700 hover:text-slate-900',
                ].join(' ')}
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
                className={[
                  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  kind === 'expense' ? 'bg-expense text-white shadow-xs' : 'text-slate-700 hover:text-slate-900',
                ].join(' ')}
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
          <Suspense fallback={loading}>
            <GoodsFields
              units={options.goodsUnits}
              locale={options.locale}
              goodsDescription={goodsDescription}
              goodsQuantityRaw={goodsQuantityRaw}
              unitId={selectedUnit?.id ?? ''}
              goodsEstimatedRaw={goodsEstimatedRaw}
              goodsLocation={goodsLocation}
              setGoodsDescription={(value) => { setGoodsDescription(value); setFormErr(null); }}
              setGoodsQuantityRaw={(value) => { setGoodsQuantityRaw(value); setFormErr(null); }}
              setGoodsUnitId={(value) => { setGoodsUnitId(value); setFormErr(null); }}
              setGoodsEstimatedRaw={(value) => { setGoodsEstimatedRaw(value); setFormErr(null); }}
              setGoodsLocation={(value) => { setGoodsLocation(value); setFormErr(null); }}
              t={t}
            />
          </Suspense>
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
                {labels.quickAmounts.map(({ amount, label }) => (
                  <button
                    key={amount}
                    type="button"
                    data-testid={`quick-amount-${amount}`}
                    onClick={() => {
                      setAmountRaw(String(amount));
                      setFormErr(null);
                    }}
                    className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-semibold tabular-nums text-slate-800 active:scale-[0.98] active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {options.paymentMethods.length > 1 && (
              <Suspense fallback={loading}>
                <EntryPaymentMethods
                  methods={options.paymentMethods}
                  label={t('paymentMethodLabel')}
                  paymentMethodId={paymentMethodId}
                  setPaymentMethodId={setPaymentMethodId}
                />
              </Suspense>
            )}

          </>
        )}
      </section>

      {kind === 'income' && (
        <label className="grid gap-1.5 text-sm font-medium text-slate-800">
          {t('slipNumber')}
          <input
            name="slipNumber"
            className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base"
            maxLength={80}
            value={slipNumber}
            onChange={(event) => setSlipNumber(event.target.value)}
          />
        </label>
      )}

      <Suspense fallback={loading}>
        <EntryVoucher
          title={kind === 'expense' && mode === 'money' ? t('voucherSection') : t('attachmentSection')}
          threshold={kind === 'expense' && mode === 'money' ? labels.voucherThreshold : undefined}
          required={needsVoucher && attachments.length === 0}
        >
          {localized(
            <AttachmentPicker
              key={`${kind}:${mode}:${idempotencyKey}`}
              entryKey={idempotencyKey}
              slug={options.slug}
              maxFiles={1}
              disabled={!options.writable}
              onUploadingChange={setUploading}
              onRemoved={(r2Key) => setAttachments((current) => current.filter((attachment) => attachment.r2Key !== r2Key))}
              onUploaded={async (uploaded) => {
                setAttachments((prev) => [...prev, ...uploaded]);
                setFormErr(null);
              }}
            />
          )}
        </EntryVoucher>
      </Suspense>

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
          <ChevronDown aria-hidden="true" className={detailsOpen ? 'size-5 rotate-180 text-slate-500 transition-transform' : 'size-5 text-slate-500 transition-transform'} />
        </button>
        {detailsOpen && (
          <Suspense fallback={loading}>
            <EntryDetails options={options} entryDate={entryDate} memo={memo} setEntryDate={setEntryDate} setMemo={setMemo} t={t}>
              {effectiveKind === 'income' && localized(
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
            </EntryDetails>
          </Suspense>
        )}
      </section>

      {formErr && (
        <div role="alert" data-testid="error-state" className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-expense" />
          <p className="min-w-0 text-base font-semibold">{formErr}</p>
        </div>
      )}

      <StickyActionBar>
        <button
          type="button"
          data-testid="entry-review-btn"
          disabled={!options.writable || uploading || availableHeads.length === 0}
          onClick={handleReviewClick}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand px-5 text-base font-medium text-white transition-colors hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
        >
          {t('reviewSubmit')}
        </button>
      </StickyActionBar>

      {confirmOpen && localized(
        <EntryConfirmation
          locale={options.locale}
          mode={mode}
          kind={kind}
          amountPoisha={amountPoisha}
          goodsDescription={goodsDescription}
          goodsConfirmQtyDisplay={goodsConfirmQtyDisplay}
          goodsEstimatedPoisha={goodsEstimatedPoisha}
          goodsLocation={goodsLocation}
          selectedFund={selectedFund}
          selectedHead={selectedHead}
          selectedSubtype={selectedSubtype}
          selectedMethod={selectedMethod}
          date={options.isCollector ? options.today : entryDate}
          selectedDonor={selectedDonor}
          payerName={payerName}
          attachmentCount={attachments.length}
          submitting={submitting}
          serverErr={serverErr}
          onClose={() => { if (!submitting) setConfirmOpen(false); }}
          onConfirm={handleConfirmSubmit}
        />
      )}
    </div>
  );
}
