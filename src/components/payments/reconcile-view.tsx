'use client';

import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileImage,
  Loader2,
  QrCode,
  Receipt,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useMemo, useState } from 'react';
import { ChipGrid } from '@/components/entry/chip-grid';
import { parseAmountSafe } from '@/components/entry/entry-helpers';
import { FundPills } from '@/components/fund/fund-pills';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { AttachmentPicker, type UploadedAttachment } from '@/components/upload/attachment-picker';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import type {
  ManualPaymentProvider,
  PaymentIntentWorkspaceDto,
  PaymentsWorkspaceDto,
} from '@/server/payments/reconcile';
import {
  getPaymentSlipUrlAction,
  reconcilePaymentAction,
  rejectPaymentAction,
  retryBkashPaymentAction,
  submitManualPaymentAction,
} from '@/server/payments/reconcile-actions';
import { BanglaQrCard } from './bangla-qr-card';

const KNOWN_LEDGER_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function statusBadgeClass(status: PaymentIntentWorkspaceDto['status']): string {
  switch (status) {
    case 'reconciled':
    case 'paid':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'pending':
    case 'created':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'cancelled':
    case 'failed':
    case 'expired':
      return 'border-slate-200 bg-slate-100 text-slate-700';
  }
}

export function ReconcileView({ initialData }: { initialData: PaymentsWorkspaceDto }) {
  const t = useTranslations('reconcilePayments');
  const tUi = useTranslations('ui');
  const tEntry = useTranslations('entry');
  const tLedgerErr = useTranslations('errors.ledger');
  const format = useFormatter();
  const router = useRouter();

  const pmSelectId = useId();
  const amountInputId = useId();
  const bankNameInputId = useId();
  const referenceInputId = useId();
  const payerNameInputId = useId();
  const payerMobileInputId = useId();
  const noteInputId = useId();
  const txnIdInputId = useId();
  const entryDateInputId = useId();
  const feeInputId = useId();
  const reconcilePayerId = useId();
  const reconcileMemoId = useId();
  const rejectReasonId = useId();

  const data = initialData;

  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Submit Manual Payment Form state
  const [provider, setProvider] = useState<ManualPaymentProvider>(() =>
    initialData.bankMethods.length === 0 && initialData.banglaQrMethods.length > 0 ? 'bangla_qr' : 'bank',
  );
  const availableMethods = useMemo(
    () => (provider === 'bank' ? data.bankMethods : data.banglaQrMethods),
    [provider, data.bankMethods, data.banglaQrMethods],
  );
  const [paymentMethodId, setPaymentMethodId] = useState<string>(() => availableMethods[0]?.id ?? '');
  const resolvedMethodId = useMemo(
    () => (availableMethods.some((m) => m.id === paymentMethodId) ? paymentMethodId : (availableMethods[0]?.id ?? '')),
    [availableMethods, paymentMethodId],
  );

  const [fundId, setFundId] = useState<string>(() => data.funds[0]?.id ?? '');
  const resolvedFundId = useMemo(
    () => (data.funds.some((f) => f.id === fundId) ? fundId : (data.funds[0]?.id ?? '')),
    [data.funds, fundId],
  );

  const availableHeads = useMemo(
    () => data.heads.filter((h) => h.scope === 'global' || h.allowedFundIds.includes(resolvedFundId)),
    [data.heads, resolvedFundId],
  );
  const [headId, setHeadId] = useState<string>(() => availableHeads[0]?.id ?? '');
  const resolvedHeadId = useMemo(
    () => (availableHeads.some((h) => h.id === headId) ? headId : (availableHeads[0]?.id ?? '')),
    [availableHeads, headId],
  );

  const availableSubtypes = useMemo(
    () => data.subtypes.filter((s) => s.headId === resolvedHeadId),
    [data.subtypes, resolvedHeadId],
  );
  const [subtypeId, setSubtypeId] = useState<string | null>(null);
  const resolvedSubtypeId = useMemo(
    () => (subtypeId && availableSubtypes.some((s) => s.id === subtypeId) ? subtypeId : null),
    [availableSubtypes, subtypeId],
  );

  const [amountRaw, setAmountRaw] = useState('');
  const [bankName, setBankName] = useState('');
  const [reference, setReference] = useState('');
  const [payerName, setPayerName] = useState('');
  const [payerMobile, setPayerMobile] = useState('');
  const [note, setNote] = useState('');
  const [slip, setSlip] = useState<UploadedAttachment | null>(null);
  const [pickerResetKey, setPickerResetKey] = useState(0);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Reconcile BottomSheet state
  const [reconcileTarget, setReconcileTarget] = useState<PaymentIntentWorkspaceDto | null>(null);
  const [txnIdRaw, setTxnIdRaw] = useState('');
  const [reconcileDate, setReconcileDate] = useState(data.today);
  const [feeRaw, setFeeRaw] = useState('');
  const [reconcilePayer, setReconcilePayer] = useState('');
  const [reconcileMemo, setReconcileMemo] = useState('');
  const [reconcileErr, setReconcileErr] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);

  // Reject BottomSheet state
  const [rejectTarget, setRejectTarget] = useState<PaymentIntentWorkspaceDto | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectErr, setRejectErr] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);

  // Slip Preview BottomSheet state
  const [slipPreview, setSlipPreview] = useState<{ item: PaymentIntentWorkspaceDto; url: string } | null>(null);
  const [loadingSlipId, setLoadingSlipId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const mapErrorText = (code: string) =>
    KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR');

  const parsedSubmitAmount = useMemo(() => parseAmountSafe(amountRaw), [amountRaw]);
  const parsedFeeAmount = useMemo(() => {
    if (!feeRaw.trim()) return { poisha: 0, error: null };
    return parseAmountSafe(feeRaw);
  }, [feeRaw]);

  async function handleSubmitManual(e: React.FormEvent) {
    e.preventDefault();
    setSubmitErr(null);
    setBanner(null);

    if (!resolvedMethodId) {
      setSubmitErr(t('submit.errors.methodRequired'));
      return;
    }
    if (!resolvedFundId || !resolvedHeadId) {
      setSubmitErr(t('submit.errors.headRequired'));
      return;
    }
    if (!parsedSubmitAmount.poisha) {
      setSubmitErr(t(`submit.errors.amount_${parsedSubmitAmount.error ?? 'required'}`));
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitManualPaymentAction(data.slug, {
        provider,
        paymentMethodId: resolvedMethodId,
        fundId: resolvedFundId,
        headId: resolvedHeadId,
        subtypeId: resolvedSubtypeId,
        donorId: null,
        payerMobile: trimText(payerMobile) || null,
        payerName: trimText(payerName) || null,
        bankName: provider === 'bank' ? trimText(bankName) || null : null,
        reference: trimText(reference) || null,
        note: trimText(note) || null,
        amount: parsedSubmitAmount.poisha,
        slip,
      });

      if (!res.ok) {
        if (res.code === 'INVALID_INPUT' && res.fieldErrors?.payerMobile) {
          setSubmitErr(t('submit.errors.invalidMobile'));
        } else {
          setSubmitErr(mapErrorText(res.code));
        }
        return;
      }

      setAmountRaw('');
      setBankName('');
      setReference('');
      setPayerName('');
      setPayerMobile('');
      setNote('');
      setSlip(null);
      setPickerResetKey((k) => k + 1);
      setBanner({ kind: 'success', text: t('submit.success') });
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  function openReconcileSheet(item: PaymentIntentWorkspaceDto) {
    setReconcileTarget(item);
    setTxnIdRaw(item.reference ?? '');
    setReconcileDate(data.today);
    setFeeRaw('');
    setReconcilePayer(item.payerName ?? '');
    setReconcileMemo(item.note ?? '');
    setReconcileErr(null);
  }

  async function handleConfirmReconcile(e: React.FormEvent) {
    e.preventDefault();
    if (!reconcileTarget) return;
    setReconcileErr(null);

    const txn = trimText(txnIdRaw);
    if (!txn) {
      setReconcileErr(t('reconcileSheet.errors.txnRequired'));
      return;
    }
    if (parsedFeeAmount.error !== null || parsedFeeAmount.poisha === null) {
      setReconcileErr(t('reconcileSheet.errors.feeInvalid'));
      return;
    }

    setReconciling(true);
    try {
      const res = await reconcilePaymentAction(data.slug, {
        intentId: reconcileTarget.id,
        providerTxnId: txn,
        entryDate: reconcileDate || undefined,
        feePoisha: parsedFeeAmount.poisha,
        payerName: trimText(reconcilePayer) || null,
        memo: trimText(reconcileMemo) || null,
      });
      if (!res.ok) {
        setReconcileErr(mapErrorText(res.code));
        return;
      }

      setReconcileTarget(null);
      setBanner({
        kind: 'success',
        text: res.data.receipt
          ? t('reconcileSheet.successWithReceipt', { receiptNo: res.data.receipt.receiptNo })
          : t('reconcileSheet.success'),
      });
      router.refresh();
    } finally {
      setReconciling(false);
    }
  }

  function openRejectSheet(item: PaymentIntentWorkspaceDto) {
    setRejectTarget(item);
    setRejectReason('');
    setRejectErr(null);
  }

  async function handleConfirmReject(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setRejectErr(null);

    const reason = trimText(rejectReason);
    if (!reason) {
      setRejectErr(t('rejectSheet.errors.reasonRequired'));
      return;
    }

    setRejecting(true);
    try {
      const res = await rejectPaymentAction(data.slug, {
        intentId: rejectTarget.id,
        reason,
      });
      if (!res.ok) {
        setRejectErr(mapErrorText(res.code));
        return;
      }

      setRejectTarget(null);
      setBanner({ kind: 'success', text: t('rejectSheet.success') });
      router.refresh();
    } finally {
      setRejecting(false);
    }
  }

  async function handleViewSlip(item: PaymentIntentWorkspaceDto) {
    setLoadingSlipId(item.id);
    setBanner(null);
    try {
      const res = await getPaymentSlipUrlAction(data.slug, item.id);
      if (!res.ok) {
        setBanner({ kind: 'error', text: mapErrorText(res.code) });
        return;
      }
      setSlipPreview({ item, url: res.data.url });
    } finally {
      setLoadingSlipId(null);
    }
  }

  async function handleRetryBkash(item: PaymentIntentWorkspaceDto) {
    if (retryingId) return;
    setRetryingId(item.id);
    setBanner(null);
    try {
      const res = await retryBkashPaymentAction(data.slug, item.id);
      if (!res.ok) {
        setBanner({ kind: 'error', text: mapErrorText(res.code) });
        return;
      }
      setBanner({
        kind: 'success',
        text: res.data.receipt
          ? t('reconcileSheet.successWithReceipt', { receiptNo: res.data.receipt.receiptNo })
          : t('reconcileSheet.success'),
      });
      router.refresh();
    } finally {
      setRetryingId(null);
    }
  }

  const providerLabel = (p: PaymentIntentWorkspaceDto['provider']) =>
    p === 'bank' ? t('providers.bank') : p === 'bangla_qr' ? t('providers.bangla_qr') : t('providers.bkash');

  return (
    <div className="flex flex-col gap-6">
      {!data.writable && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{t('readOnlyNotice')}</span>
        </div>
      )}

      <div aria-live="polite">
        {banner && (
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            data-testid="payments-banner"
            className={cn(
              'flex items-start gap-2.5 rounded-xl border p-3.5 text-sm font-medium',
              banner.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900',
            )}
          >
            {banner.kind === 'success' ? (
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-700" />
            ) : (
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-rose-700" />
            )}
            <span>{banner.text}</span>
          </div>
        )}
      </div>

      {/* 1. Static Bangla QR Showcase */}
      <section data-testid="bangla-qr-section" className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-lg font-semibold text-slate-900">{t('qrSection.title')}</h2>
          <p className="text-sm text-slate-600">{t('qrSection.subtitle')}</p>
        </div>

        {data.banglaQrDisplays.length === 0 ? (
          <EmptyState
            icon={<QrCode aria-hidden="true" className="size-6" />}
            title={t('qrSection.emptyTitle')}
            description={t('qrSection.emptyDesc')}
            action={
              data.canReconcile ? (
                <Link
                  href={`/${data.locale}/t/${data.slug}/settings`}
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
                >
                  {t('qrSection.configureLink')}
                </Link>
              ) : undefined
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {data.banglaQrDisplays.map((qrItem) => (
              <BanglaQrCard
                key={qrItem.paymentMethodId}
                item={qrItem}
                typeLabel={t(`qrSection.types.${qrItem.type}`)}
                accountLabel={t('qrSection.accountLabel')}
                scanHint={t('qrSection.scanHint')}
              />
            ))}
          </div>
        )}
      </section>

      {/* 2. Submit Bank Slip / Bangla QR Pending Payment */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
        <div className="mb-4 flex flex-col gap-0.5">
          <h2 className="text-lg font-semibold text-slate-900">{t('submit.title')}</h2>
          <p className="text-sm text-slate-600">{t('submit.subtitle')}</p>
        </div>

        <form data-testid="manual-payment-form" onSubmit={handleSubmitManual} className="flex flex-col gap-4">
          {/* Provider toggle */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-slate-800">{t('submit.providerLabel')}</span>
            <div
              role="radiogroup"
              aria-label={t('submit.providerLabel')}
              className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-100 p-1"
            >
              {(['bank', 'bangla_qr'] as const).map((p) => {
                const selected = provider === p;
                const Icon = p === 'bank' ? Building2 : QrCode;
                return (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`provider-toggle-${p}`}
                    onClick={() => setProvider(p)}
                    className={cn(
                      'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors active:scale-[0.98]',
                      selected ? 'bg-brand text-white shadow-xs' : 'text-slate-700 hover:text-slate-900',
                    )}
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    <span>{t(`providers.${p}`)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Payment method select */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={pmSelectId} className="text-sm font-medium text-slate-800">
              {t('submit.methodLabel')}
            </label>
            {availableMethods.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <p>{t('submit.noMethodForProvider', { provider: t(`providers.${provider}`) })}</p>
                {data.canReconcile && (
                  <Link
                    href={`/${data.locale}/t/${data.slug}/settings`}
                    className="mt-1.5 inline-block font-semibold text-brand underline"
                  >
                    {t('qrSection.configureLink')}
                  </Link>
                )}
              </div>
            ) : (
              <select
                id={pmSelectId}
                data-testid="manual-pm-select"
                value={resolvedMethodId}
                onChange={(e) => setPaymentMethodId(e.target.value)}
                disabled={!data.writable || submitting}
                className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              >
                {availableMethods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.accountNumber ? `${m.label} (${m.accountNumber})` : m.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Fund pills */}
          {data.funds.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-slate-800">{tUi('fundLabel')}</span>
              <FundPills
                funds={data.funds}
                value={resolvedFundId}
                onChange={setFundId}
                locale={data.locale}
              />
            </div>
          )}

          {/* Income Head chips */}
          <ChipGrid
            items={availableHeads}
            value={resolvedHeadId}
            onChange={(id) => {
              setHeadId(id);
              setSubtypeId(null);
            }}
            locale={data.locale}
            label={tEntry('headLabel')}
            searchPlaceholder={tEntry('searchChipPlaceholder')}
            emptyText={tEntry('noHeads')}
            testIdPrefix="payment-head-chip"
          />

          {/* Optional Subtype chips */}
          {availableSubtypes.length > 0 && (
            <ChipGrid
              items={availableSubtypes}
              value={resolvedSubtypeId}
              onChange={(id) => setSubtypeId((prev) => (prev === id ? null : id))}
              locale={data.locale}
              label={tEntry('subtypeLabel')}
              searchPlaceholder={tEntry('searchChipPlaceholder')}
              testIdPrefix="payment-subtype-chip"
            />
          )}

          {/* Amount */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={amountInputId} className="text-sm font-medium text-slate-800">
              {t('submit.amountLabel')}
            </label>
            <Input
              id={amountInputId}
              data-testid="manual-amount-input"
              type="text"
              inputMode="decimal"
              value={amountRaw}
              onChange={(e) => setAmountRaw(e.target.value)}
              placeholder={t('submit.amountPlaceholder')}
              disabled={!data.writable || submitting}
            />
            {parsedSubmitAmount.poisha !== null && (
              <p className="text-xs font-medium tabular-nums text-emerald-700">
                {formatTaka(parsedSubmitAmount.poisha, data.locale)}
              </p>
            )}
          </div>

          {/* Bank name (for bank provider) + Reference */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {provider === 'bank' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={bankNameInputId} className="text-sm font-medium text-slate-800">
                  {t('submit.bankNameLabel')}
                </label>
                <Input
                  id={bankNameInputId}
                  data-testid="manual-bank-name-input"
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder={t('submit.bankNamePlaceholder')}
                  disabled={!data.writable || submitting}
                />
              </div>
            )}

            <div className={cn('flex flex-col gap-1.5', provider !== 'bank' && 'sm:col-span-2')}>
              <label htmlFor={referenceInputId} className="text-sm font-medium text-slate-800">
                {t('submit.referenceLabel')}
              </label>
              <Input
                id={referenceInputId}
                data-testid="manual-reference-input"
                type="text"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder={t('submit.referencePlaceholder')}
                disabled={!data.writable || submitting}
              />
            </div>
          </div>

          {/* Payer name & mobile */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={payerNameInputId} className="text-sm font-medium text-slate-800">
                {t('submit.payerNameLabel')}
              </label>
              <Input
                id={payerNameInputId}
                data-testid="manual-payer-name-input"
                type="text"
                value={payerName}
                onChange={(e) => setPayerName(e.target.value)}
                placeholder={t('submit.payerNamePlaceholder')}
                disabled={!data.writable || submitting}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={payerMobileInputId} className="text-sm font-medium text-slate-800">
                {t('submit.payerMobileLabel')}
              </label>
              <Input
                id={payerMobileInputId}
                data-testid="manual-payer-mobile-input"
                type="tel"
                inputMode="tel"
                value={payerMobile}
                onChange={(e) => setPayerMobile(e.target.value)}
                placeholder="01XXXXXXXXX"
                disabled={!data.writable || submitting}
              />
            </div>
          </div>

          {/* Note */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={noteInputId} className="text-sm font-medium text-slate-800">
              {t('submit.noteLabel')}
            </label>
            <Input
              id={noteInputId}
              data-testid="manual-note-input"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('submit.notePlaceholder')}
              disabled={!data.writable || submitting}
            />
          </div>

          {/* Optional Slip Upload */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-slate-800">{t('submit.slipLabel')}</span>
            <AttachmentPicker
              key={pickerResetKey}
              slug={data.slug}
              maxFiles={1}
              disabled={!data.writable || submitting}
              onUploaded={(items) => {
                setSlip(items[0] ?? null);
              }}
            />
          </div>

          {submitErr && (
            <p
              role="alert"
              data-testid="manual-submit-error"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-800"
            >
              {submitErr}
            </p>
          )}

          <Button
            type="submit"
            data-testid="submit-manual-payment-btn"
            disabled={!data.writable || submitting || availableMethods.length === 0}
            className="w-full"
          >
            {submitting && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            <span>{submitting ? t('submit.submitting') : t('submit.submitButton')}</span>
          </Button>
        </form>
      </section>

      {/* 3. Pending Reconciliation Queue */}
      <section data-testid="pending-reconcile-queue" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{t('pendingQueue.title')}</h2>
            <p className="text-sm text-slate-600">
              {data.canReconcile ? t('pendingQueue.subtitleCashier') : t('pendingQueue.subtitleCollector')}
            </p>
          </div>
          <span
            data-testid="pending-queue-count"
            className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-full bg-amber-100 px-2.5 text-xs font-bold tabular-nums text-amber-900"
          >
            {data.pendingIntents.length}
          </span>
        </div>

        {data.pendingIntents.length === 0 ? (
          <EmptyState
            icon={<Clock aria-hidden="true" className="size-6" />}
            title={t('pendingQueue.emptyTitle')}
            description={t('pendingQueue.emptyDesc')}
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {data.pendingIntents.map((item) => {
              const fundLabel = displayName({ name: item.fundName, nameBn: item.fundNameBn }, data.locale);
              const headLabel = displayName({ name: item.headName, nameBn: item.headNameBn }, data.locale);
              const subtypeLabel = item.subtypeName
                ? displayName({ name: item.subtypeName, nameBn: item.subtypeNameBn }, data.locale)
                : null;
              return (
                <li
                  key={item.id}
                  data-testid={`pending-intent-${item.id}`}
                  className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                            statusBadgeClass(item.status),
                          )}
                        >
                          <Clock aria-hidden="true" className="size-3" />
                          <span>{t(`status.${item.status}`)}</span>
                        </span>
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                          {providerLabel(item.provider)} · {item.paymentMethodLabel}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-slate-900">
                        {fundLabel} · {headLabel}
                        {subtypeLabel ? ` · ${subtypeLabel}` : ''}
                      </p>
                    </div>
                    <Money
                      value={item.amount}
                      locale={data.locale}
                      kind="income"
                      kindLabel={tUi('moneyKind.income')}
                      showSign={false}
                      className="shrink-0 text-lg text-slate-900"
                    />
                  </div>

                  <dl className="grid grid-cols-1 gap-1 text-xs text-slate-600 sm:grid-cols-2">
                    {item.bankName && (
                      <div>
                        <dt className="inline font-medium text-slate-700">{t('labels.bankName')}: </dt>
                        <dd className="inline">{item.bankName}</dd>
                      </div>
                    )}
                    {item.reference && (
                      <div>
                        <dt className="inline font-medium text-slate-700">{t('labels.reference')}: </dt>
                        <dd className="inline tabular-nums">{item.reference}</dd>
                      </div>
                    )}
                    {(item.payerName || item.donorName) && (
                      <div>
                        <dt className="inline font-medium text-slate-700">{t('labels.payer')}: </dt>
                        <dd className="inline">{item.donorName ?? item.payerName}</dd>
                      </div>
                    )}
                    {item.payerMobile && (
                      <div>
                        <dt className="inline font-medium text-slate-700">{t('labels.mobile')}: </dt>
                        <dd className="inline tabular-nums">{item.payerMobile}</dd>
                      </div>
                    )}
                    {item.submittedByName && (
                      <div>
                        <dt className="inline font-medium text-slate-700">{t('labels.submittedBy')}: </dt>
                        <dd className="inline">{item.submittedByName}</dd>
                      </div>
                    )}
                    <div>
                      <dt className="inline font-medium text-slate-700">{t('labels.submittedAt')}: </dt>
                      <dd className="inline">
                        {format.dateTime(new Date(item.createdAtIso), { dateStyle: 'medium', timeStyle: 'short' })}
                      </dd>
                    </div>
                  </dl>

                  {item.note && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{item.note}</p>}

                  {item.provider === 'bkash' && item.providerConfirmed && (
                    <div
                      data-testid={`bkash-confirmed-notice-${item.id}`}
                      className="flex flex-col gap-1 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                    >
                      <span className="font-semibold tabular-nums">
                        {t('bkash.confirmedUnposted', { trxId: item.providerTxnId ?? '' })}
                      </span>
                      {item.lastPostError && (
                        <span>
                          {t('bkash.lastError', {
                            reason: KNOWN_LEDGER_ERRORS.has(item.lastPostError)
                              ? tLedgerErr(item.lastPostError as LedgerErrorCode)
                              : item.lastPostError,
                          })}
                        </span>
                      )}
                    </div>
                  )}

                  {data.canReconcile ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {item.provider === 'bkash' ? (
                        <Button
                          type="button"
                          data-testid={`retry-bkash-btn-${item.id}`}
                          disabled={!data.writable || retryingId === item.id}
                          onClick={() => handleRetryBkash(item)}
                          className="min-h-11"
                        >
                          {retryingId === item.id ? (
                            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                          ) : (
                            <CheckCircle2 aria-hidden="true" className="size-4" />
                          )}
                          <span>{item.providerConfirmed ? t('bkash.retryPost') : t('bkash.verifyAndPost')}</span>
                        </Button>
                      ) : (
                        <>
                          {item.hasSlip && (
                            <Button
                              type="button"
                              variant="outline"
                              data-testid={`view-slip-btn-${item.id}`}
                              disabled={loadingSlipId === item.id}
                              onClick={() => handleViewSlip(item)}
                            >
                              {loadingSlipId === item.id ? (
                                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                              ) : (
                                <FileImage aria-hidden="true" className="size-4" />
                              )}
                              <span>{t('pendingQueue.viewSlip')}</span>
                            </Button>
                          )}
                          <Button
                            type="button"
                            data-testid={`reconcile-btn-${item.id}`}
                            disabled={!data.writable}
                            onClick={() => openReconcileSheet(item)}
                          >
                            <CheckCircle2 aria-hidden="true" className="size-4" />
                            <span>{t('pendingQueue.reconcile')}</span>
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            data-testid={`reject-btn-${item.id}`}
                            disabled={!data.writable}
                            onClick={() => openRejectSheet(item)}
                          >
                            <XCircle aria-hidden="true" className="size-4" />
                            <span>{t('pendingQueue.reject')}</span>
                          </Button>
                        </>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs font-medium text-amber-800">{t('pendingQueue.awaitingCashier')}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 4. Recent Reconciled & Cancelled Intents */}
      <section data-testid="recent-reconcile-list" className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-slate-900">{t('recent.title')}</h2>

        {data.recentIntents.length === 0 ? (
          <EmptyState
            icon={<Receipt aria-hidden="true" className="size-6" />}
            title={t('recent.emptyTitle')}
            description={t('recent.emptyDesc')}
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {data.recentIntents.map((item) => {
              const fundLabel = displayName({ name: item.fundName, nameBn: item.fundNameBn }, data.locale);
              const headLabel = displayName({ name: item.headName, nameBn: item.headNameBn }, data.locale);
              return (
                <li
                  key={item.id}
                  data-testid={`recent-intent-${item.id}`}
                  className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                            statusBadgeClass(item.status),
                          )}
                        >
                          {item.status === 'reconciled' || item.status === 'paid' ? (
                            <CheckCircle2 aria-hidden="true" className="size-3" />
                          ) : (
                            <XCircle aria-hidden="true" className="size-3" />
                          )}
                          <span>{t(`status.${item.status}`)}</span>
                        </span>
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                          {providerLabel(item.provider)} · {item.paymentMethodLabel}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-slate-900">
                        {fundLabel} · {headLabel}
                      </p>
                    </div>
                    <Money
                      value={item.amount}
                      locale={data.locale}
                      kind="income"
                      kindLabel={tUi('moneyKind.income')}
                      showSign={false}
                      className="shrink-0 text-base text-slate-900"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                    {item.providerTxnId && (
                      <span className="tabular-nums">
                        {t('labels.txnId')}: <strong>{item.providerTxnId}</strong>
                      </span>
                    )}
                    {item.receiptNo && (
                      <span className="tabular-nums">
                        {t('labels.receiptNo')}: <strong>{item.receiptNo}</strong>
                      </span>
                    )}
                    {item.feePoisha > 0 && (
                      <span className="tabular-nums text-rose-700">
                        {t('labels.fee')}: {formatTaka(item.feePoisha, data.locale)}
                      </span>
                    )}
                    {item.reconciledByName && (
                      <span>
                        {t('labels.verifiedBy')}: {item.reconciledByName}
                      </span>
                    )}
                    {item.rejectionReason && (
                      <span className="text-rose-700">
                        {t('labels.rejectionReason')}: {item.rejectionReason}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Reconcile BottomSheet */}
      <BottomSheet
        open={reconcileTarget !== null}
        onClose={() => {
          if (!reconciling) setReconcileTarget(null);
        }}
        title={t('reconcileSheet.title')}
        description={
          reconcileTarget
            ? `${providerLabel(reconcileTarget.provider)} · ${formatTaka(reconcileTarget.amount, data.locale)}`
            : undefined
        }
        closeLabel={t('close')}
      >
        <form data-testid="reconcile-sheet-form" onSubmit={handleConfirmReconcile} className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={txnIdInputId} className="text-sm font-medium text-slate-800">
              {t('reconcileSheet.txnIdLabel')}
            </label>
            <Input
              id={txnIdInputId}
              data-testid="reconcile-txn-input"
              type="text"
              value={txnIdRaw}
              onChange={(e) => setTxnIdRaw(e.target.value)}
              placeholder={t('reconcileSheet.txnIdPlaceholder')}
              disabled={reconciling}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={entryDateInputId} className="text-sm font-medium text-slate-800">
                {t('reconcileSheet.entryDateLabel')}
              </label>
              <Input
                id={entryDateInputId}
                data-testid="reconcile-date-input"
                type="date"
                min={data.minDate}
                max={data.today}
                value={reconcileDate}
                onChange={(e) => setReconcileDate(e.target.value)}
                disabled={reconciling}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={feeInputId} className="text-sm font-medium text-slate-800">
                {t('reconcileSheet.feeLabel')}
              </label>
              <Input
                id={feeInputId}
                data-testid="reconcile-fee-input"
                type="text"
                inputMode="decimal"
                value={feeRaw}
                onChange={(e) => setFeeRaw(e.target.value)}
                placeholder="0"
                disabled={reconciling}
              />
            </div>
          </div>
          <p className="text-xs text-slate-600">{t('reconcileSheet.feeHint')}</p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reconcilePayerId} className="text-sm font-medium text-slate-800">
                {t('submit.payerNameLabel')}
              </label>
              <Input
                id={reconcilePayerId}
                type="text"
                value={reconcilePayer}
                onChange={(e) => setReconcilePayer(e.target.value)}
                disabled={reconciling}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reconcileMemoId} className="text-sm font-medium text-slate-800">
                {t('submit.noteLabel')}
              </label>
              <Input
                id={reconcileMemoId}
                type="text"
                value={reconcileMemo}
                onChange={(e) => setReconcileMemo(e.target.value)}
                disabled={reconciling}
              />
            </div>
          </div>

          {reconcileErr && (
            <p
              role="alert"
              data-testid="reconcile-sheet-error"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800"
            >
              {reconcileErr}
            </p>
          )}

          <Button type="submit" data-testid="confirm-reconcile-btn" disabled={reconciling} className="w-full">
            {reconciling && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            <span>{reconciling ? t('reconcileSheet.submitting') : t('reconcileSheet.confirm')}</span>
          </Button>
        </form>
      </BottomSheet>

      {/* Reject BottomSheet */}
      <BottomSheet
        open={rejectTarget !== null}
        onClose={() => {
          if (!rejecting) setRejectTarget(null);
        }}
        title={t('rejectSheet.title')}
        description={
          rejectTarget
            ? `${providerLabel(rejectTarget.provider)} · ${formatTaka(rejectTarget.amount, data.locale)}`
            : undefined
        }
        closeLabel={t('close')}
      >
        <form data-testid="reject-sheet-form" onSubmit={handleConfirmReject} className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={rejectReasonId} className="text-sm font-medium text-slate-800">
              {t('rejectSheet.reasonLabel')}
            </label>
            <Input
              id={rejectReasonId}
              data-testid="reject-reason-input"
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder={t('rejectSheet.reasonPlaceholder')}
              disabled={rejecting}
            />
          </div>

          {rejectErr && (
            <p
              role="alert"
              data-testid="reject-sheet-error"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800"
            >
              {rejectErr}
            </p>
          )}

          <Button
            type="submit"
            variant="destructive"
            data-testid="confirm-reject-btn"
            disabled={rejecting}
            className="w-full"
          >
            {rejecting && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            <span>{rejecting ? t('rejectSheet.submitting') : t('rejectSheet.confirm')}</span>
          </Button>
        </form>
      </BottomSheet>

      {/* Slip Preview BottomSheet */}
      <BottomSheet
        open={slipPreview !== null}
        onClose={() => setSlipPreview(null)}
        title={t('slipPreview.title')}
        description={slipPreview?.item.reference ?? undefined}
        closeLabel={t('close')}
      >
        {slipPreview && (
          <div data-testid="slip-preview-content" className="flex flex-col gap-4 pb-2">
            {slipPreview.item.slipMime?.startsWith('image/') ? (
              /* eslint-disable-next-line @next/next/no-img-element -- presigned R2 GET URL opened by cashier */
              <img
                src={slipPreview.url}
                alt={t('slipPreview.title')}
                className="max-h-96 w-full rounded-xl border border-slate-200 bg-slate-50 object-contain"
              />
            ) : (
              <p className="text-sm text-slate-700">{t('slipPreview.pdfHint')}</p>
            )}
            <a
              href={slipPreview.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              <ExternalLink aria-hidden="true" className="size-4" />
              <span>{t('slipPreview.openLink')}</span>
            </a>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
