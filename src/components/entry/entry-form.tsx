'use client';

import { ArrowDownLeft, ArrowUpRight, ChevronDown, Package } from 'lucide-react';
import { lazy, Suspense, useId, useMemo, useState } from 'react';
import { LocalizedFundPills, LocalizedModeToggle, type EntryMode } from '@/components/fund/fund-pills-controls';
import { StickyActionBar } from '@/components/layout/sticky-action-bar';
import { LocalizedAttachmentPicker, type UploadedAttachment } from '@/components/upload/attachment-picker-core';
import type { DonorDto } from '@/server/donors/service';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';
import type { EntryFormOptions } from '@/server/reports/entry-options';
import { ChipGrid } from './chip-grid';
import type { EntryFormLabels, EntryGoodsDraft, EntryLabelKey } from './entry-form-labels';
import type { EntryReceiptSummary } from './entry-receipt-card';

const EntrySecondaryView = lazy(() => import('./entry-secondary-views'));

type ReceiptPageModule = typeof import('@/lib/receipt-book-page');
let cachedReceiptPageMod: ReceiptPageModule | null = null;

function newIdempotencyKey(): string {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `entry-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

interface ValidatedReview {
  amountPoisha: number | null;
  goodsEstimatedPoisha: number | null;
  goodsQtyMilli: number | null;
  goodsConfirmQtyDisplay: string;
}

const EMPTY_REVIEW: ValidatedReview = {
  amountPoisha: null,
  goodsEstimatedPoisha: null,
  goodsQtyMilli: null,
  goodsConfirmQtyDisplay: '',
};

const SLIP_ERROR_KEYS = {
  invalid_format: 'slipPageInvalid',
  out_of_range: 'slipPageOutOfRange',
  already_used: 'slipPageAlreadyUsed',
  no_books: 'slipNoActiveBook',
} as const;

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
    () => options.heads.filter((h) => h.kind === effectiveKind && (h.scope === 'global' || h.allowedFundIds.includes(fundId))),
    [options.heads, effectiveKind, fundId],
  );
  const [headId, setHeadId] = useState<string>(() => availableHeads[0]?.id ?? '');
  const resolvedHeadId = useMemo(
    () => (availableHeads.some((h) => h.id === headId) ? headId : (availableHeads[0]?.id ?? '')),
    [availableHeads, headId],
  );

  const availableSubtypes = useMemo(
    () => options.subtypes.filter((s) => s.headId === resolvedHeadId),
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
  const [extraUsedPages, setExtraUsedPages] = useState<number[]>([]);
  const [memo, setMemo] = useState('');
  const [uploading, setUploading] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const [goods, setGoods] = useState<EntryGoodsDraft>(() => ({
    description: '',
    quantityRaw: '',
    unitId: options.goodsUnits[0]?.id ?? '',
    estimatedRaw: '',
    location: '',
  }));
  const [receiptPageMod, setReceiptPageMod] = useState<ReceiptPageModule | null>(() => cachedReceiptPageMod);

  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());
  const [formErr, setFormErr] = useState<string | null>(null);
  const [voucherRequiredErr, setVoucherRequiredErr] = useState(false);
  const [validatedReview, setValidatedReview] = useState<ValidatedReview>(EMPTY_REVIEW);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<EntryReceiptSummary | null>(null);

  const selectedFund = options.funds.find((f) => f.id === fundId);
  const selectedHead = availableHeads.find((h) => h.id === resolvedHeadId);
  const selectedSubtype = availableSubtypes.find((s) => s.id === resolvedSubtypeId);
  const selectedMethod = options.paymentMethods.find((pm) => pm.id === paymentMethodId);
  const selectedUnit = options.goodsUnits.find((u) => u.id === goods.unitId) ?? options.goodsUnits[0];
  const hasActiveBooks = Object.keys(options.receiptBookPages.ranges).length > 0;
  const hasSlipText = effectiveKind === 'income' && slipNumber.trim() !== '';
  const slipCheck = useMemo(
    () =>
      !hasSlipText
        ? ({ status: 'empty' } as const)
        : receiptPageMod
          ? receiptPageMod.checkReceiptBookPage(slipNumber, options.receiptBookPages, extraUsedPages)
          : ({ status: 'loading' } as const),
    [hasSlipText, receiptPageMod, slipNumber, options.receiptBookPages, extraUsedPages],
  );
  const slipErrKey =
    effectiveKind === 'income' && slipCheck.status in SLIP_ERROR_KEYS
      ? SLIP_ERROR_KEYS[slipCheck.status as keyof typeof SLIP_ERROR_KEYS]
      : null;
  const slipInvalid = slipCheck.status === 'loading' || slipErrKey !== null;
  const slipErrorText = slipErrKey ? t(slipErrKey) : null;
  const paperSlip =
    effectiveKind === 'income' && slipCheck.status === 'valid'
      ? { canonical: slipCheck.canonical, bookNumber: slipCheck.bookNumber }
      : null;

  function patchGoods(patch: Partial<EntryGoodsDraft>) {
    setGoods((prev) => ({ ...prev, ...patch }));
    setFormErr(null);
  }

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
    setVoucherRequiredErr(false);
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
    setVoucherRequiredErr(false);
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

  async function handleReviewClick() {
    if (uploading || slipInvalid) return;
    setFormErr(null);
    setVoucherRequiredErr(false);
    setServerErr(null);
    if (!options.writable) return;

    if (!resolvedHeadId) {
      setFormErr(t('noHeads'));
      return;
    }

    const { validateEntryReview } = await import('./entry-submit');
    const review = validateEntryReview({
      mode,
      kind,
      locale: options.locale,
      voucherRequiredAbove: options.voucherRequiredAbove,
      attachmentCount: attachments.length,
      amountRaw,
      goods,
      selectedUnit,
    });
    if (!review.ok) {
      setVoucherRequiredErr(Boolean(review.voucherRequired));
      setFormErr(t(review.errorKey));
      return;
    }

    setValidatedReview({
      amountPoisha: review.amountPoisha,
      goodsEstimatedPoisha: review.goodsEstimatedPoisha,
      goodsQtyMilli: review.goodsQtyMilli,
      goodsConfirmQtyDisplay: review.goodsConfirmQtyDisplay,
    });
    setConfirmOpen(true);
  }

  function recordUsedSlipPage() {
    if (slipCheck.status === 'valid') {
      const used = slipCheck.page;
      setExtraUsedPages((prev) => (prev.includes(used) ? prev : [...prev, used]));
    }
  }

  async function handleConfirmSubmit() {
    if (submitting || !selectedFund || !selectedHead) return;
    setSubmitting(true);
    setServerErr(null);

    try {
      const { submitEntry } = await import('./entry-submit');
      const res = await submitEntry({
        mode,
        kind,
        options,
        selectedFund,
        selectedHead,
        selectedSubtype,
        selectedMethod,
        selectedUnit,
        amountPoisha: validatedReview.amountPoisha,
        goods,
        goodsQtyMilli: validatedReview.goodsQtyMilli,
        goodsEstimatedPoisha: validatedReview.goodsEstimatedPoisha,
        entryDate,
        selectedDonor,
        payerName,
        memo,
        slipNumber,
        paperSlip,
        attachments,
        idempotencyKey,
      });
      if (!res.ok) {
        if (res.code === 'RECEIPT_PAGE_ALREADY_USED') recordUsedSlipPage();
        setServerErr(mapServerError(res.code));
        return;
      }
      recordUsedSlipPage();
      setConfirmOpen(false);
      setReceipt(res.receipt);
    } catch {
      setServerErr(labels.ledgerErrors.SERVER_ERROR);
    } finally {
      setSubmitting(false);
    }
  }

  function handleAnotherEntry() {
    setAmountRaw('');
    setGoods((prev) => ({ description: '', quantityRaw: '', unitId: prev.unitId, estimatedRaw: '', location: '' }));
    setValidatedReview(EMPTY_REVIEW);
    setSelectedDonor(null);
    setPayerName('');
    setMemo('');
    setSlipNumber('');
    setAttachments([]);
    setFormErr(null);
    setVoucherRequiredErr(false);
    setServerErr(null);
    setConfirmOpen(false);
    setIdempotencyKey(newIdempotencyKey());
    setReceipt(null);
  }

  const loading = <p role="status" className="text-sm text-slate-600">{labels.loading}</p>;

  if (receipt) {
    return (
      <Suspense fallback={loading}>
        <EntrySecondaryView
          view="receipt"
          locale={options.locale}
          messages={labels.optionalMessages}
          summary={receipt}
          onAnother={handleAnotherEntry}
        />
      </Suspense>
    );
  }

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
            <EntrySecondaryView
              view="goods"
              units={options.goodsUnits}
              locale={options.locale}
              goods={goods}
              unitId={selectedUnit?.id ?? ''}
              onGoodsChange={patchGoods}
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
                  setVoucherRequiredErr(false);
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
                      setVoucherRequiredErr(false);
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
                <EntrySecondaryView
                  view="paymentMethods"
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

      {effectiveKind === 'income' && (
        <div className="flex flex-col gap-1">
          <label className="grid gap-1.5 text-sm font-medium text-slate-800">
            {t('slipNumber')}
            <input
              name="slipNumber"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={10}
              disabled={!options.writable || !hasActiveBooks}
              aria-invalid={slipInvalid ? 'true' : undefined}
              className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
              value={slipNumber}
              onChange={(event) => {
                const next = event.target.value;
                setSlipNumber(next);
                if (next.trim() !== '' && !cachedReceiptPageMod) {
                  void import('@/lib/receipt-book-page').then((mod) => {
                    cachedReceiptPageMod = mod;
                    setReceiptPageMod(mod);
                  });
                }
              }}
            />
          </label>
          {!hasActiveBooks ? (
            <p data-testid="slip-book-hint" className="text-xs text-slate-600">
              {t('slipNoActiveBook')}
            </p>
          ) : slipCheck.status === 'valid' && receiptPageMod ? (
            <p data-testid="slip-book-hint" aria-live="polite" className="text-xs font-medium text-brand">
              {t('slipBookMatched').replace('{book}', receiptPageMod.localizeDigits(slipCheck.bookNumber, options.locale))}
            </p>
          ) : null}
          {slipErrorText && (
            <p role="alert" data-testid="slip-book-error" className="text-xs font-medium text-expense">
              {slipErrorText}
            </p>
          )}
        </div>
      )}

      <div data-testid="entry-voucher-box" className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
        <span className="text-sm font-semibold text-slate-900">
          {kind === 'expense' && mode === 'money' ? t('voucherSection') : t('attachmentSection')}
        </span>
        {kind === 'expense' && mode === 'money' && labels.voucherThreshold && (
          <p
            data-testid="voucher-threshold-hint"
            className={voucherRequiredErr && attachments.length === 0 ? 'text-sm font-medium text-expense' : 'text-sm text-slate-600'}
          >
            {labels.voucherThreshold}
          </p>
        )}
        <LocalizedAttachmentPicker
          key={`${kind}:${mode}:${idempotencyKey}`}
          entryKey={idempotencyKey}
          slug={options.slug}
          maxFiles={1}
          disabled={!options.writable}
          labels={labels.uploads}
          onUploadingChange={setUploading}
          onRemoved={(r2Key) => setAttachments((current) => current.filter((attachment) => attachment.r2Key !== r2Key))}
          onUploaded={async (uploaded) => {
            setAttachments((prev) => [...prev, ...uploaded]);
            setFormErr(null);
            setVoucherRequiredErr(false);
          }}
        />
      </div>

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
            <EntrySecondaryView
              view="details"
              locale={options.locale}
              messages={labels.optionalMessages}
              slug={options.slug}
              writable={options.writable}
              canIssuePin={options.canIssuePin}
              showDonor={effectiveKind === 'income'}
              options={options}
              entryDate={entryDate}
              memo={memo}
              selectedDonor={selectedDonor}
              payerName={payerName}
              setEntryDate={setEntryDate}
              setMemo={setMemo}
              onSelectDonor={setSelectedDonor}
              onPayerNameChange={setPayerName}
              t={t}
            />
          </Suspense>
        )}
      </section>

      {formErr && (
        <div role="alert" data-testid="error-state" className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
          <span aria-hidden="true" className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-expense text-xs font-bold text-white">!</span>
          <p className="min-w-0 text-base font-semibold">{formErr}</p>
        </div>
      )}

      <StickyActionBar>
        <button
          type="button"
          data-testid="entry-review-btn"
          disabled={!options.writable || uploading || availableHeads.length === 0 || slipInvalid}
          onClick={handleReviewClick}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand px-5 text-base font-medium text-white transition-colors hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
        >
          {t('reviewSubmit')}
        </button>
      </StickyActionBar>

      {confirmOpen && (
        <Suspense fallback={loading}>
          <EntrySecondaryView
            view="confirm"
            locale={options.locale}
            messages={labels.optionalMessages}
            mode={mode}
            kind={kind}
            amountPoisha={validatedReview.amountPoisha}
            goods={goods}
            goodsConfirmQtyDisplay={validatedReview.goodsConfirmQtyDisplay}
            goodsEstimatedPoisha={validatedReview.goodsEstimatedPoisha}
            selectedFund={selectedFund}
            selectedHead={selectedHead}
            selectedSubtype={selectedSubtype}
            selectedMethod={selectedMethod}
            date={options.isCollector ? options.today : entryDate}
            selectedDonor={selectedDonor}
            payerName={payerName}
            paperSlip={paperSlip}
            attachmentCount={attachments.length}
            submitting={submitting}
            serverErr={serverErr}
            onClose={() => { if (!submitting) setConfirmOpen(false); }}
            onConfirm={handleConfirmSubmit}
          />
        </Suspense>
      )}
    </div>
  );
}
