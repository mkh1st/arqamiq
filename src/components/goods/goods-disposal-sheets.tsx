'use client';

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import {
  calculateProRataBookValue,
  formatQuantity,
  milliToInputString,
  parseQuantitySafe,
} from '@/lib/goods';
import { formatTaka, MoneyError, toPoisha } from '@/lib/money';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { cn } from '@/lib/utils';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import type {
  DisposeGoodsResultData,
  GoodsItemDto,
  GoodsPaymentMethodDto,
  SellGoodsResultData,
} from '@/server/ledger/goods';
import {
  distributeGoodsAction,
  sellGoodsAction,
  writeOffGoodsAction,
} from '@/server/ledger/goods-actions';

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function parsePositiveTaka(raw: string): number | null {
  if (!raw.trim()) return null;
  try {
    const p = toPoisha(raw);
    return p > 0 ? p : null;
  } catch (err) {
    if (err instanceof MoneyError) return null;
    return null;
  }
}

function validateQty(
  rawQty: string,
  item: GoodsItemDto,
  locale: 'bn' | 'en',
  t: ReturnType<typeof useTranslations<'goods'>>,
): { milli: number | null; error: string | null } {
  if (!trimText(rawQty)) {
    return { milli: null, error: t('fieldErrors.quantityRequired') };
  }
  const parsed = parseQuantitySafe(rawQty);
  if (parsed.error || parsed.milli === null) {
    return { milli: null, error: t('fieldErrors.quantityInvalid') };
  }
  if (parsed.milli > item.remainingMilli) {
    return {
      milli: null,
      error: t('fieldErrors.quantityExceeds', { remaining: formatQuantity(item.remainingMilli, locale) }),
    };
  }
  return { milli: parsed.milli, error: null };
}

function DisposalQuantityInput({
  inputId,
  testId,
  allBtnTestId,
  value,
  onChange,
  onUseAll,
  label,
  placeholder,
  useAllLabel,
}: {
  inputId: string;
  testId: string;
  allBtnTestId: string;
  value: string;
  onChange: (val: string) => void;
  onUseAll: () => void;
  label: string;
  placeholder: string;
  useAllLabel: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-slate-800">
          {label}
        </label>
        <button
          type="button"
          data-testid={allBtnTestId}
          onClick={onUseAll}
          className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-100 active:scale-[0.98]"
        >
          {useAllLabel}
        </button>
      </div>
      <input
        id={inputId}
        data-testid={testId}
        type="text"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      />
    </div>
  );
}

function SellSheetForm({
  slug,
  locale,
  item,
  paymentMethods,
  submitting,
  setSubmitting,
  onSuccess,
}: {
  slug: string;
  locale: 'bn' | 'en';
  item: GoodsItemDto;
  paymentMethods: GoodsPaymentMethodDto[];
  submitting: boolean;
  setSubmitting: (v: boolean) => void;
  onSuccess: (res: SellGoodsResultData) => void;
}) {
  const t = useTranslations('goods');
  const tLedgerErr = useTranslations('errors.ledger');
  const qtyId = useId();
  const proceedsId = useId();
  const pmId = useId();
  const noteId = useId();

  const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
  const [qtyRaw, setQtyRaw] = useState(() => milliToInputString(item.remainingMilli));
  const [proceedsRaw, setProceedsRaw] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState(() => paymentMethods[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [idemKey] = useState(() => ulid());
  const [err, setErr] = useState<string | null>(null);

  const parsedQty = useMemo(() => parseQuantitySafe(qtyRaw), [qtyRaw]);
  const validQty =
    parsedQty.error === null && parsedQty.milli !== null && parsedQty.milli <= item.remainingMilli
      ? parsedQty.milli
      : null;

  const previewBookOut = useMemo(() => {
    if (validQty === null || item.estimatedValue === null) return 0;
    return calculateProRataBookValue(item.bookValue, validQty, item.remainingMilli);
  }, [item.bookValue, item.estimatedValue, item.remainingMilli, validQty]);

  const proceedsPoisha = useMemo(() => parsePositiveTaka(proceedsRaw), [proceedsRaw]);

  async function handleConfirm() {
    if (submitting) return;
    const qtyCheck = validateQty(qtyRaw, item, locale, t);
    if (qtyCheck.error || qtyCheck.milli === null) {
      setErr(qtyCheck.error);
      return;
    }
    if (proceedsPoisha === null) {
      setErr(t('fieldErrors.proceedsRequired'));
      return;
    }
    if (!paymentMethodId) {
      setErr(t('fieldErrors.paymentMethodRequired'));
      return;
    }

    setSubmitting(true);
    setErr(null);
    try {
      const res = await sellGoodsAction(slug, {
        itemId: item.id,
        quantityMilli: qtyCheck.milli,
        proceeds: proceedsPoisha,
        paymentMethodId,
        note: trimText(note) || null,
        idempotencyKey: idemKey,
      });
      if (!res.ok) {
        setErr(KNOWN_ERRORS.has(res.code) ? tLedgerErr(res.code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR'));
        return;
      }
      onSuccess(res.data);
    } catch {
      setErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setSubmitting(false);
    }
  }

  const diff = proceedsPoisha !== null && validQty !== null ? proceedsPoisha - previewBookOut : null;

  return (
    <div className="flex flex-col gap-4 pb-2">
      <DisposalQuantityInput
        inputId={qtyId}
        testId="goods-sell-qty-input"
        allBtnTestId="goods-sell-all-btn"
        value={qtyRaw}
        onChange={(v) => {
          setQtyRaw(v);
          setErr(null);
        }}
        onUseAll={() => {
          setQtyRaw(milliToInputString(item.remainingMilli));
          setErr(null);
        }}
        label={t('sellSheet.quantityLabel', { unit: unitLabel })}
        placeholder={t('sellSheet.quantityPlaceholder')}
        useAllLabel={t('actions.useAll')}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={proceedsId} className="text-sm font-medium text-slate-800">
          {t('sellSheet.proceedsLabel')}
        </label>
        <input
          id={proceedsId}
          data-testid="goods-sell-proceeds-input"
          type="text"
          inputMode="decimal"
          value={proceedsRaw}
          onChange={(e) => {
            setProceedsRaw(e.target.value);
            setErr(null);
          }}
          placeholder={t('sellSheet.proceedsPlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={pmId} className="text-sm font-medium text-slate-800">
          {t('sellSheet.paymentMethodLabel')}
        </label>
        <select
          id={pmId}
          data-testid="goods-sell-pm-select"
          value={paymentMethodId}
          onChange={(e) => {
            setPaymentMethodId(e.target.value);
            setErr(null);
          }}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          {paymentMethods.map((pm) => (
            <option key={pm.id} value={pm.id}>
              {pm.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={noteId} className="text-sm font-medium text-slate-800">
          {t('sellSheet.noteLabel')}
        </label>
        <input
          id={noteId}
          data-testid="goods-sell-note-input"
          type="text"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('sellSheet.notePlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>

      {validQty !== null && (
        <div
          data-testid="goods-sell-preview"
          className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
        >
          {item.estimatedValue !== null ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">{t('sellSheet.bookValueOutLabel')}</span>
                <span className="font-semibold tabular-nums text-slate-900">
                  {formatTaka(previewBookOut, locale)}
                </span>
              </div>
              {diff !== null && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">
                    {diff > 0
                      ? t('sellSheet.gainLabel')
                      : diff < 0
                        ? t('sellSheet.lossLabel')
                        : t('sellSheet.atBookLabel')}
                  </span>
                  {diff !== 0 && (
                    <span
                      className={cn(
                        'font-semibold tabular-nums',
                        diff > 0 ? 'text-income' : 'text-expense',
                      )}
                    >
                      {diff > 0 ? '+' : '−'}
                      {formatTaka(Math.abs(diff), locale)}
                    </span>
                  )}
                </div>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-700">{t('sellSheet.unvaluedProceedsNotice')}</p>
          )}
        </div>
      )}

      {err && <ErrorState title={err} />}

      <Button
        type="button"
        size="lg"
        data-testid="goods-sell-confirm-btn"
        disabled={submitting}
        onClick={handleConfirm}
        className="w-full"
      >
        {submitting && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
        <span>{submitting ? t('sellSheet.saving') : t('sellSheet.confirm')}</span>
      </Button>
    </div>
  );
}

function DistributeSheetForm({
  slug,
  locale,
  item,
  submitting,
  setSubmitting,
  onSuccess,
}: {
  slug: string;
  locale: 'bn' | 'en';
  item: GoodsItemDto;
  submitting: boolean;
  setSubmitting: (v: boolean) => void;
  onSuccess: (res: DisposeGoodsResultData) => void;
}) {
  const t = useTranslations('goods');
  const tLedgerErr = useTranslations('errors.ledger');
  const qtyId = useId();
  const noteId = useId();

  const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
  const [qtyRaw, setQtyRaw] = useState(() => milliToInputString(item.remainingMilli));
  const [note, setNote] = useState('');
  const [idemKey] = useState(() => ulid());
  const [err, setErr] = useState<string | null>(null);

  const parsedQty = useMemo(() => parseQuantitySafe(qtyRaw), [qtyRaw]);
  const validQty =
    parsedQty.error === null && parsedQty.milli !== null && parsedQty.milli <= item.remainingMilli
      ? parsedQty.milli
      : null;

  const previewBookOut = useMemo(() => {
    if (validQty === null || item.estimatedValue === null) return 0;
    return calculateProRataBookValue(item.bookValue, validQty, item.remainingMilli);
  }, [item.bookValue, item.estimatedValue, item.remainingMilli, validQty]);

  async function handleConfirm() {
    if (submitting) return;
    const qtyCheck = validateQty(qtyRaw, item, locale, t);
    if (qtyCheck.error || qtyCheck.milli === null) {
      setErr(qtyCheck.error);
      return;
    }

    setSubmitting(true);
    setErr(null);
    try {
      const res = await distributeGoodsAction(slug, {
        itemId: item.id,
        quantityMilli: qtyCheck.milli,
        note: trimText(note) || null,
        idempotencyKey: idemKey,
      });
      if (!res.ok) {
        setErr(KNOWN_ERRORS.has(res.code) ? tLedgerErr(res.code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR'));
        return;
      }
      onSuccess(res.data);
    } catch {
      setErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 pb-2">
      <DisposalQuantityInput
        inputId={qtyId}
        testId="goods-distribute-qty-input"
        allBtnTestId="goods-distribute-all-btn"
        value={qtyRaw}
        onChange={(v) => {
          setQtyRaw(v);
          setErr(null);
        }}
        onUseAll={() => {
          setQtyRaw(milliToInputString(item.remainingMilli));
          setErr(null);
        }}
        label={t('distributeSheet.quantityLabel', { unit: unitLabel })}
        placeholder={t('distributeSheet.quantityPlaceholder')}
        useAllLabel={t('actions.useAll')}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={noteId} className="text-sm font-medium text-slate-800">
          {t('distributeSheet.noteLabel')}
        </label>
        <input
          id={noteId}
          data-testid="goods-distribute-note-input"
          type="text"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('distributeSheet.notePlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>

      {validQty !== null && (
        <div
          data-testid="goods-distribute-preview"
          className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
        >
          {item.estimatedValue !== null ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-600">{t('distributeSheet.bookValueOutLabel')}</span>
              <span className="font-semibold tabular-nums text-slate-900">
                {formatTaka(previewBookOut, locale)}
              </span>
            </div>
          ) : (
            <p className="text-xs text-slate-700">{t('distributeSheet.unvaluedNotice')}</p>
          )}
        </div>
      )}

      {err && <ErrorState title={err} />}

      <Button
        type="button"
        size="lg"
        data-testid="goods-distribute-confirm-btn"
        disabled={submitting}
        onClick={handleConfirm}
        className="w-full"
      >
        {submitting && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
        <span>{submitting ? t('distributeSheet.saving') : t('distributeSheet.confirm')}</span>
      </Button>
    </div>
  );
}

function WriteOffSheetForm({
  slug,
  locale,
  item,
  submitting,
  setSubmitting,
  onSuccess,
}: {
  slug: string;
  locale: 'bn' | 'en';
  item: GoodsItemDto;
  submitting: boolean;
  setSubmitting: (v: boolean) => void;
  onSuccess: (res: DisposeGoodsResultData) => void;
}) {
  const t = useTranslations('goods');
  const tLedgerErr = useTranslations('errors.ledger');
  const qtyId = useId();
  const reasonId = useId();

  const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
  const [qtyRaw, setQtyRaw] = useState(() => milliToInputString(item.remainingMilli));
  const [reason, setReason] = useState('');
  const [idemKey] = useState(() => ulid());
  const [err, setErr] = useState<string | null>(null);

  const parsedQty = useMemo(() => parseQuantitySafe(qtyRaw), [qtyRaw]);
  const validQty =
    parsedQty.error === null && parsedQty.milli !== null && parsedQty.milli <= item.remainingMilli
      ? parsedQty.milli
      : null;

  const previewBookOut = useMemo(() => {
    if (validQty === null || item.estimatedValue === null) return 0;
    return calculateProRataBookValue(item.bookValue, validQty, item.remainingMilli);
  }, [item.bookValue, item.estimatedValue, item.remainingMilli, validQty]);

  async function handleConfirm() {
    if (submitting) return;
    const qtyCheck = validateQty(qtyRaw, item, locale, t);
    if (qtyCheck.error || qtyCheck.milli === null) {
      setErr(qtyCheck.error);
      return;
    }
    const trimmedReason = trimText(reason);
    if (trimmedReason.length < 5) {
      setErr(t('fieldErrors.reasonTooShort'));
      return;
    }

    setSubmitting(true);
    setErr(null);
    try {
      const res = await writeOffGoodsAction(slug, {
        itemId: item.id,
        quantityMilli: qtyCheck.milli,
        reason: trimmedReason,
        idempotencyKey: idemKey,
      });
      if (!res.ok) {
        setErr(KNOWN_ERRORS.has(res.code) ? tLedgerErr(res.code as LedgerErrorCode) : tLedgerErr('SERVER_ERROR'));
        return;
      }
      onSuccess(res.data);
    } catch {
      setErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 pb-2">
      <DisposalQuantityInput
        inputId={qtyId}
        testId="goods-writeoff-qty-input"
        allBtnTestId="goods-writeoff-all-btn"
        value={qtyRaw}
        onChange={(v) => {
          setQtyRaw(v);
          setErr(null);
        }}
        onUseAll={() => {
          setQtyRaw(milliToInputString(item.remainingMilli));
          setErr(null);
        }}
        label={t('writeOffSheet.quantityLabel', { unit: unitLabel })}
        placeholder={t('writeOffSheet.quantityPlaceholder')}
        useAllLabel={t('actions.useAll')}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={reasonId} className="text-sm font-medium text-slate-800">
          {t('writeOffSheet.reasonLabel')}
        </label>
        <input
          id={reasonId}
          data-testid="goods-writeoff-reason-input"
          type="text"
          maxLength={500}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setErr(null);
          }}
          placeholder={t('writeOffSheet.reasonPlaceholder')}
          className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
      </div>

      {validQty !== null && (
        <div
          data-testid="goods-writeoff-preview"
          className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-sm"
        >
          {item.estimatedValue !== null ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-rose-900">{t('writeOffSheet.bookValueOutLabel')}</span>
              <span className="font-semibold tabular-nums text-expense">
                {formatTaka(previewBookOut, locale)}
              </span>
            </div>
          ) : (
            <p className="text-xs text-rose-900">{t('writeOffSheet.unvaluedNotice')}</p>
          )}
        </div>
      )}

      {err && <ErrorState title={err} />}

      <Button
        type="button"
        variant="destructive"
        size="lg"
        data-testid="goods-writeoff-confirm-btn"
        disabled={submitting}
        onClick={handleConfirm}
        className="w-full"
      >
        {submitting && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
        <span>{submitting ? t('writeOffSheet.saving') : t('writeOffSheet.confirm')}</span>
      </Button>
    </div>
  );
}

export function GoodsDisposalSheets({
  slug,
  locale,
  paymentMethods,
  sellTarget,
  distributeTarget,
  writeOffTarget,
  onCloseSell,
  onCloseDistribute,
  onCloseWriteOff,
  onSold,
  onDistributed,
  onWrittenOff,
}: {
  slug: string;
  locale: 'bn' | 'en';
  paymentMethods: GoodsPaymentMethodDto[];
  sellTarget: GoodsItemDto | null;
  distributeTarget: GoodsItemDto | null;
  writeOffTarget: GoodsItemDto | null;
  onCloseSell: () => void;
  onCloseDistribute: () => void;
  onCloseWriteOff: () => void;
  onSold: (res: SellGoodsResultData) => void;
  onDistributed: (res: DisposeGoodsResultData) => void;
  onWrittenOff: (res: DisposeGoodsResultData) => void;
}) {
  const t = useTranslations('goods');
  const [submitting, setSubmitting] = useState(false);

  function itemDesc(item: GoodsItemDto | null): string | undefined {
    if (!item) return undefined;
    const unitLabel = displayName({ name: item.unitName, nameBn: item.unitNameBn }, locale);
    return `${item.description} · ${formatQuantity(item.remainingMilli, locale)} ${unitLabel}`;
  }

  return (
    <>
      <BottomSheet
        open={sellTarget !== null}
        onClose={() => {
          if (!submitting) onCloseSell();
        }}
        title={t('sellSheet.title')}
        description={itemDesc(sellTarget)}
        closeLabel={t('sellSheet.close')}
      >
        {sellTarget && (
          <SellSheetForm
            key={`${sellTarget.id}-${sellTarget.remainingMilli}`}
            slug={slug}
            locale={locale}
            item={sellTarget}
            paymentMethods={paymentMethods}
            submitting={submitting}
            setSubmitting={setSubmitting}
            onSuccess={onSold}
          />
        )}
      </BottomSheet>

      <BottomSheet
        open={distributeTarget !== null}
        onClose={() => {
          if (!submitting) onCloseDistribute();
        }}
        title={t('distributeSheet.title')}
        description={itemDesc(distributeTarget)}
        closeLabel={t('distributeSheet.close')}
      >
        {distributeTarget && (
          <DistributeSheetForm
            key={`${distributeTarget.id}-${distributeTarget.remainingMilli}`}
            slug={slug}
            locale={locale}
            item={distributeTarget}
            submitting={submitting}
            setSubmitting={setSubmitting}
            onSuccess={onDistributed}
          />
        )}
      </BottomSheet>

      <BottomSheet
        open={writeOffTarget !== null}
        onClose={() => {
          if (!submitting) onCloseWriteOff();
        }}
        title={t('writeOffSheet.title')}
        description={itemDesc(writeOffTarget)}
        closeLabel={t('writeOffSheet.close')}
      >
        {writeOffTarget && (
          <WriteOffSheetForm
            key={`${writeOffTarget.id}-${writeOffTarget.remainingMilli}`}
            slug={slug}
            locale={locale}
            item={writeOffTarget}
            submitting={submitting}
            setSubmitting={setSubmitting}
            onSuccess={onWrittenOff}
          />
        )}
      </BottomSheet>
    </>
  );
}
