'use client';

import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpFromLine,
  Banknote,
  Calendar,
  Landmark,
  Loader2,
  Paperclip,
  RotateCcw,
  Smartphone,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { newIdempotencyKey, parseAmountSafe } from '@/components/entry/entry-helpers';
import { FundPills } from '@/components/fund/fund-pills';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { StickyActionBar } from '@/components/layout/sticky-action-bar';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { AttachmentPicker, type UploadedAttachment } from '@/components/upload/attachment-picker';
import { Link, useRouter } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import { reverseEntryAction } from '@/server/ledger/actions';
import type {
  BankMoveFundDto,
  BankMoveItemDto,
  BankMovePaymentMethodDto,
  BankMoveWorkspaceDto,
  PaymentMethodType,
} from '@/server/ledger/cashMove';
import { getBankMoveWorkspaceAction, postCashMoveAction } from '@/server/ledger/cashMove-actions';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';

type MoveMode = 'deposit' | 'withdraw' | 'custom';

const KNOWN_LEDGER_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);
const QUICK_AMOUNTS = [500, 1000, 5000, 10000] as const;

function pmIcon(type: PaymentMethodType) {
  if (type === 'cash') return Banknote;
  if (type === 'bank') return Landmark;
  return Smartphone;
}

function balanceForMethodInFund(
  fund: BankMoveFundDto | undefined,
  pm: BankMovePaymentMethodDto | undefined,
): number {
  if (!fund || !pm) return 0;
  if (pm.type === 'cash') return fund.cashBalance;
  return fund.accounts.find((a) => a.paymentMethodId === pm.id)?.balance ?? 0;
}

/**
 * Mobile-first Cash ↔ Bank / MFS intra-fund move builder (`/t/[slug]/bank`):
 * 1. Fund pills + per-fund liquid balances (cash box + each bank/MFS + total liquid)
 * 2. Quick modes: Deposit (Cash → Bank), Withdraw (Bank → Cash), Custom Move
 * 3. Amount input (Bangla/ASCII digits), optional slip upload, memo, Confirm sheet & Reversal list.
 */
export function BankMoveView({
  slug,
  locale,
  canManageSettings,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  canManageSettings: boolean;
  initialData: BankMoveWorkspaceDto;
}) {
  const t = useTranslations('bankMove');
  const tEntry = useTranslations('entry');
  const tUi = useTranslations('ui');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const amountInputId = useId();
  const dateInputId = useId();
  const memoInputId = useId();
  const reverseReasonId = useId();

  const [data, setData] = useState<BankMoveWorkspaceDto>(initialData);

  const cashMethods = useMemo(
    () => data.paymentMethods.filter((pm) => pm.type === 'cash'),
    [data.paymentMethods],
  );
  const nonCashMethods = useMemo(
    () => data.paymentMethods.filter((pm) => pm.type !== 'cash'),
    [data.paymentMethods],
  );

  const [fundId, setFundId] = useState<string>(() => data.funds[0]?.id ?? '');
  const [mode, setMode] = useState<MoveMode>('deposit');
  const [fromPmId, setFromPmId] = useState<string>(() => cashMethods[0]?.id ?? data.paymentMethods[0]?.id ?? '');
  const [toPmId, setToPmId] = useState<string>(
    () => nonCashMethods[0]?.id ?? data.paymentMethods.find((p) => p.id !== (cashMethods[0]?.id ?? ''))?.id ?? '',
  );

  const [amountRaw, setAmountRaw] = useState('');
  const [entryDate, setEntryDate] = useState(data.today);
  const [memo, setMemo] = useState('');
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [pickerKey, setPickerKey] = useState(0);
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());

  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string; testId: string } | null>(null);

  // Reversal BottomSheet state
  const [revTarget, setRevTarget] = useState<BankMoveItemDto | null>(null);
  const [revReason, setRevReason] = useState('');
  const [revIdemKey, setRevIdemKey] = useState('');
  const [revErr, setRevErr] = useState<string | null>(null);
  const [revPending, setRevPending] = useState(false);

  const selectedFund = useMemo(
    () => data.funds.find((f) => f.id === fundId) ?? data.funds[0],
    [data.funds, fundId],
  );
  const fromPm = useMemo(
    () => data.paymentMethods.find((pm) => pm.id === fromPmId),
    [data.paymentMethods, fromPmId],
  );
  const toPm = useMemo(
    () => data.paymentMethods.find((pm) => pm.id === toPmId),
    [data.paymentMethods, toPmId],
  );

  const sourceBalance = balanceForMethodInFund(selectedFund, fromPm);
  const parsedAmount = useMemo(() => parseAmountSafe(amountRaw), [amountRaw]);
  const amountPoisha = parsedAmount.poisha;

  const hasEnoughMethods = data.paymentMethods.length >= 2;
  const missingNonCashForQuick = (mode === 'deposit' || mode === 'withdraw') && nonCashMethods.length === 0;

  function formatErrCode(code: LedgerErrorCode): string {
    return KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code) : tLedgerErr('SERVER_ERROR');
  }

  async function refreshWorkspace() {
    const res = await getBankMoveWorkspaceAction(slug);
    if (res.ok) {
      setData(res.data);
    }
    router.refresh();
  }

  function handleSelectFund(nextFundId: string) {
    setFundId(nextFundId);
    setFormErr(null);
    setServerErr(null);
  }

  function handleModeChange(nextMode: MoveMode) {
    setMode(nextMode);
    setFormErr(null);
    setServerErr(null);

    if (nextMode === 'deposit') {
      const cashId = cashMethods[0]?.id ?? '';
      const destId = nonCashMethods.some((m) => m.id === toPmId)
        ? toPmId
        : (nonCashMethods[0]?.id ?? '');
      setFromPmId(cashId);
      setToPmId(destId);
      return;
    }

    if (nextMode === 'withdraw') {
      const srcId = nonCashMethods.some((m) => m.id === fromPmId)
        ? fromPmId
        : (nonCashMethods[0]?.id ?? '');
      const cashId = cashMethods[0]?.id ?? '';
      setFromPmId(srcId);
      setToPmId(cashId);
      return;
    }

    // custom
    const nextFrom = data.paymentMethods.some((m) => m.id === fromPmId)
      ? fromPmId
      : (data.paymentMethods[0]?.id ?? '');
    const nextTo =
      toPmId && toPmId !== nextFrom && data.paymentMethods.some((m) => m.id === toPmId)
        ? toPmId
        : (data.paymentMethods.find((m) => m.id !== nextFrom)?.id ?? '');
    setFromPmId(nextFrom);
    setToPmId(nextTo);
  }

  function handleReviewClick() {
    setFormErr(null);
    setServerErr(null);
    if (!data.writable || !selectedFund) return;

    if (missingNonCashForQuick) {
      setFormErr(t('fieldErrors.noNonCashMethod'));
      return;
    }
    if (!fromPmId || !toPmId) {
      setFormErr(t('fieldErrors.sameMethod'));
      return;
    }
    if (fromPmId === toPmId) {
      setFormErr(t('fieldErrors.sameMethod'));
      return;
    }

    if (parsedAmount.error) {
      setFormErr(tEntry(`amountErrors.${parsedAmount.error}`));
      return;
    }
    if (amountPoisha === null) {
      setFormErr(tEntry('amountErrors.required'));
      return;
    }

    if (!entryDate || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
      setFormErr(t('fieldErrors.invalidDate'));
      return;
    }
    if (entryDate > data.today) {
      setFormErr(t('fieldErrors.futureDate'));
      return;
    }
    if (entryDate < data.minDate) {
      setFormErr(tLedgerErr('BACKDATE_EXCEEDED'));
      return;
    }

    setConfirmOpen(true);
  }

  async function handleConfirmSubmit() {
    if (submitting || !selectedFund || amountPoisha === null) return;
    setSubmitting(true);
    setServerErr(null);

    try {
      const res = await postCashMoveAction(slug, {
        fundId: selectedFund.id,
        fromPaymentMethodId: fromPmId,
        toPaymentMethodId: toPmId,
        amount: amountPoisha,
        entryDate,
        memo: trimText(memo) || null,
        idempotencyKey,
        attachments,
      });

      if (!res.ok) {
        if (res.fieldErrors?.toPaymentMethodId?.includes('sameMethod')) {
          setServerErr(t('fieldErrors.sameMethod'));
        } else {
          setServerErr(formatErrCode(res.code));
        }
        return;
      }

      setConfirmOpen(false);
      setAmountRaw('');
      setMemo('');
      setAttachments([]);
      setPickerKey((k) => k + 1);
      setIdempotencyKey(newIdempotencyKey());
      setBanner({ kind: 'success', text: t('messages.posted'), testId: 'bank-move-success' });
      await refreshWorkspace();
    } catch {
      setServerErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setSubmitting(false);
    }
  }

  function openReverseSheet(item: BankMoveItemDto) {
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
        setRevErr(formatErrCode(res.code));
        return;
      }

      setRevTarget(null);
      setBanner({ kind: 'success', text: t('reverse.success'), testId: 'bank-reverse-success' });
      await refreshWorkspace();
    } catch {
      setRevErr(tLedgerErr('SERVER_ERROR'));
    } finally {
      setRevPending(false);
    }
  }

  const fromOptions: BankMovePaymentMethodDto[] =
    mode === 'deposit' ? cashMethods : mode === 'withdraw' ? nonCashMethods : data.paymentMethods;
  const toOptions: BankMovePaymentMethodDto[] =
    mode === 'deposit' ? nonCashMethods : mode === 'withdraw' ? cashMethods : data.paymentMethods;

  return (
    <div className="flex flex-col gap-5 pb-24 lg:pb-6">
      {!data.writable && (
        <div
          role="status"
          data-testid="bank-move-readonly"
          className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          {t('readOnlyNotice')}
        </div>
      )}

      {banner && (
        <div
          role="status"
          data-testid={banner.testId}
          className={cn(
            'rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'success'
              ? 'border-emerald-200 bg-brand-soft text-brand'
              : 'border-rose-200 bg-rose-50 text-expense',
          )}
        >
          {banner.text}
        </div>
      )}

      {/* Fund selector + Per-fund liquid balances */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        <span className="text-sm font-semibold text-slate-700">{t('form.fundLabel')}</span>
        <FundPills
          funds={data.funds}
          value={selectedFund?.id ?? ''}
          onChange={handleSelectFund}
          locale={locale}
          label={t('form.fundLabel')}
        />

        {selectedFund && (
          <div
            data-testid="bank-fund-balances-card"
            className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
              <span className="text-sm font-semibold text-slate-800">
                {t('balancesTitle', {
                  fund: displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, locale),
                })}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-slate-600">{t('totalLiquid')}:</span>
                <span data-testid="bank-fund-total-liquid">
                  <Money value={selectedFund.totalLiquid} locale={locale} kind="neutral" className="text-base" />
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {selectedFund.accounts.map((acc) => {
                const Icon = pmIcon(acc.pmType);
                const accKey = acc.paymentMethodId ?? acc.pmType;
                return (
                  <div
                    key={accKey}
                    data-testid={`bank-acc-bal-${acc.pmType === 'cash' ? 'cash' : accKey}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                        <Icon aria-hidden="true" className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900">{acc.label}</p>
                        <p className="text-xs text-slate-500">
                          {t(`pmTypes.${acc.pmType}`)}
                          {acc.accountNumber ? ` · ${acc.accountNumber}` : ''}
                        </p>
                      </div>
                    </div>
                    <Money
                      value={acc.balance}
                      locale={locale}
                      kind="neutral"
                      className={cn('text-sm', acc.balance < 0 && 'text-expense')}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {!hasEnoughMethods ? (
        <div
          data-testid="bank-need-two-methods"
          className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5"
        >
          <p className="text-sm text-slate-700">{t('needTwoMethods')}</p>
          {canManageSettings && (
            <div>
              <Link
                href={`/t/${slug}/settings`}
                className="inline-flex min-h-11 items-center rounded-xl border border-brand bg-brand-soft px-4 text-sm font-semibold text-brand active:scale-[0.98]"
              >
                {t('goToSettings')}
              </Link>
            </div>
          )}
        </div>
      ) : (
        /* Move Builder Form */
        <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4">
          {/* Quick Mode Toggle: Deposit / Withdraw / Custom Move */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold text-slate-700">{t('modes.label')}</span>
            <div
              role="radiogroup"
              aria-label={t('modes.label')}
              data-testid="bank-mode-toggle"
              className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1"
            >
              {(
                [
                  { id: 'deposit', Icon: ArrowDownToLine },
                  { id: 'withdraw', Icon: ArrowUpFromLine },
                  { id: 'custom', Icon: ArrowLeftRight },
                ] as const
              ).map(({ id, Icon }) => {
                const selected = mode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`bank-mode-${id}`}
                    onClick={() => handleModeChange(id)}
                    className={cn(
                      'flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1.5 text-center transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                      selected
                        ? 'bg-brand text-white shadow-xs'
                        : 'text-slate-700 hover:text-slate-900',
                    )}
                  >
                    <span className="inline-flex items-center gap-1 text-xs font-semibold sm:text-sm">
                      <Icon aria-hidden="true" className="size-4 shrink-0" />
                      <span>{t(`modes.${id}`)}</span>
                    </span>
                    <span className={cn('text-[11px] leading-tight', selected ? 'text-white/90' : 'text-slate-500')}>
                      {t(`modes.${id}Sub`)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {missingNonCashForQuick ? (
            <ErrorState title={t('fieldErrors.noNonCashMethod')} />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* From Account */}
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-slate-800">{t('form.fromAccount')}</span>
                <div role="radiogroup" aria-label={t('form.fromAccount')} className="flex flex-wrap gap-2">
                  {fromOptions.map((pm) => {
                    const selected = pm.id === fromPmId;
                    const Icon = pmIcon(pm.type);
                    const bal = balanceForMethodInFund(selectedFund, pm);
                    return (
                      <button
                        key={pm.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`bank-from-pm-${pm.type === 'cash' ? 'cash' : pm.id}`}
                        onClick={() => {
                          setFromPmId(pm.id);
                          setFormErr(null);
                        }}
                        className={cn(
                          'inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-medium active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                          selected
                            ? 'border-brand bg-brand-soft font-semibold text-brand'
                            : 'border-slate-300 bg-white text-slate-800',
                        )}
                      >
                        <Icon aria-hidden="true" className="size-4 shrink-0" />
                        <span>{pm.label}</span>
                        <span className="text-xs tabular-nums text-slate-500">({formatTaka(bal, locale)})</span>
                      </button>
                    );
                  })}
                </div>
                <p data-testid="bank-from-available" className="text-xs font-medium tabular-nums text-slate-600">
                  {t('form.available', { balance: formatTaka(sourceBalance, locale) })}
                </p>
              </div>

              {/* To Account */}
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-slate-800">{t('form.toAccount')}</span>
                <div role="radiogroup" aria-label={t('form.toAccount')} className="flex flex-wrap gap-2">
                  {toOptions.map((pm) => {
                    const selected = pm.id === toPmId;
                    const Icon = pmIcon(pm.type);
                    const bal = balanceForMethodInFund(selectedFund, pm);
                    return (
                      <button
                        key={pm.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`bank-to-pm-${pm.type === 'cash' ? 'cash' : pm.id}`}
                        onClick={() => {
                          setToPmId(pm.id);
                          setFormErr(null);
                        }}
                        className={cn(
                          'inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-medium active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                          selected
                            ? 'border-brand bg-brand-soft font-semibold text-brand'
                            : 'border-slate-300 bg-white text-slate-800',
                        )}
                      >
                        <Icon aria-hidden="true" className="size-4 shrink-0" />
                        <span>{pm.label}</span>
                        <span className="text-xs tabular-nums text-slate-500">({formatTaka(bal, locale)})</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Amount Input */}
          <div className="flex flex-col gap-2">
            <label htmlFor={amountInputId} className="text-sm font-medium text-slate-800">
              {t('form.amountLabel')}
            </label>
            <input
              id={amountInputId}
              data-testid="bank-amount-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              disabled={!data.writable}
              value={amountRaw}
              onChange={(e) => {
                setAmountRaw(e.target.value);
                setFormErr(null);
              }}
              placeholder={t('form.amountPlaceholder')}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-lg font-semibold tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            />
            <div className="flex flex-wrap gap-2">
              {QUICK_AMOUNTS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  disabled={!data.writable}
                  data-testid={`bank-quick-amount-${amt}`}
                  onClick={() => {
                    setAmountRaw(String(amt));
                    setFormErr(null);
                  }}
                  className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-semibold tabular-nums text-slate-800 active:scale-[0.98] active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  {formatTaka(amt * 100, locale).replace(/\.00$|\.০০$/, '')}
                </button>
              ))}
              {sourceBalance > 0 && (
                <button
                  type="button"
                  disabled={!data.writable}
                  data-testid="bank-quick-max"
                  onClick={() => {
                    const whole = (sourceBalance / 100).toFixed(sourceBalance % 100 === 0 ? 0 : 2);
                    setAmountRaw(whole);
                    setFormErr(null);
                  }}
                  className="inline-flex min-h-11 items-center rounded-lg border border-brand/30 bg-brand-soft px-3 text-sm font-semibold text-brand active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  {t('form.maxBtn')}
                </button>
              )}
            </div>
          </div>

          {/* Date & Memo */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={dateInputId} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
                <Calendar aria-hidden="true" className="size-4 text-slate-500" />
                <span>{t('form.dateLabel')}</span>
              </label>
              <input
                id={dateInputId}
                data-testid="bank-date-input"
                type="date"
                disabled={!data.writable}
                value={entryDate}
                min={data.minDate}
                max={data.today}
                onChange={(e) => {
                  setEntryDate(e.target.value);
                  setFormErr(null);
                }}
                className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={memoInputId} className="text-sm font-medium text-slate-800">
                {t('form.memoLabel')}
              </label>
              <input
                id={memoInputId}
                data-testid="bank-memo-input"
                type="text"
                maxLength={500}
                disabled={!data.writable}
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder={t('form.memoPlaceholder')}
                className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              />
            </div>
          </div>

          {/* Optional Slip Upload */}
          <div
            data-testid="bank-slip-box"
            className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
          >
            <span className="text-sm font-semibold text-slate-900">{t('form.slipSection')}</span>
            <p className="text-xs text-slate-600">{t('form.slipHint')}</p>
            <AttachmentPicker
              key={pickerKey}
              slug={slug}
              disabled={!data.writable}
              onUploaded={async (uploaded) => {
                setAttachments((prev) => [...prev, ...uploaded]);
                setFormErr(null);
              }}
            />
          </div>

          {formErr && <ErrorState title={formErr} />}

          <StickyActionBar>
            <Button
              type="button"
              size="lg"
              data-testid="bank-review-btn"
              disabled={!data.writable || !selectedFund || missingNonCashForQuick}
              onClick={handleReviewClick}
              className="w-full"
            >
              {t('form.reviewSubmit')}
            </Button>
          </StickyActionBar>
        </section>
      )}

      {/* Recent Cash & Bank Moves */}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold text-slate-900">{t('recentTitle')}</h2>

        {data.recentMoves.length === 0 ? (
          <EmptyState title={t('emptyTitle')} description={t('emptyDesc')} />
        ) : (
          <ul data-testid="bank-moves-list" className="flex flex-col gap-3">
            {data.recentMoves.map((m) => (
              <li
                key={m.id}
                data-testid={`bank-move-item-${m.id}`}
                className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div data-testid="bank-move-route" className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                      <span>{m.fromLabel}</span>
                      <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-slate-400" />
                      <span>{m.toLabel}</span>
                    </div>
                    <p className="mt-0.5 text-xs tabular-nums text-slate-500">
                      {displayName({ name: m.fundName, nameBn: m.fundNameBn }, locale)} · {m.entryDate}
                      {m.creatorName ? ` · ${m.creatorName}` : ''}
                    </p>
                  </div>
                  <Money
                    value={m.amount}
                    locale={locale}
                    kind="transfer"
                    kindLabel={tUi('moneyKind.transfer')}
                    className="text-base"
                  />
                </div>

                {m.memo && <p className="text-sm text-slate-700">{m.memo}</p>}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {m.attachmentCount > 0 && (
                      <span
                        data-testid="bank-move-attachments-badge"
                        className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
                      >
                        <Paperclip aria-hidden="true" className="size-3" />
                        <span>{t('attachmentCount', { count: m.attachmentCount })}</span>
                      </span>
                    )}
                    {m.isReversed && (
                      <span
                        data-testid="bank-move-reversed-badge"
                        className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-expense"
                      >
                        {t('reversedBadge')}
                      </span>
                    )}
                  </div>

                  {m.canReverse && !m.isReversed && (
                    <Button
                      type="button"
                      variant="outline"
                      data-testid={`bank-reverse-btn-${m.id}`}
                      onClick={() => openReverseSheet(m)}
                      className="min-h-11 border-rose-200 text-expense hover:bg-rose-50"
                    >
                      <RotateCcw aria-hidden="true" className="size-3.5" />
                      <span>{t('reverseBtn')}</span>
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Confirm Move BottomSheet */}
      <BottomSheet
        open={confirmOpen}
        onClose={() => {
          if (!submitting) setConfirmOpen(false);
        }}
        title={t('confirm.title')}
        description={t('confirm.desc')}
        closeLabel={t('confirm.close')}
      >
        <div data-testid="bank-confirm-sheet" className="flex flex-col gap-4 pb-2">
          {amountPoisha !== null && (
            <div className="flex justify-center rounded-xl bg-slate-50 px-4 py-3">
              <Money
                value={amountPoisha}
                locale={locale}
                kind="transfer"
                kindLabel={tUi('moneyKind.transfer')}
                className="text-2xl"
              />
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-slate-500">{t('confirm.fund')}</dt>
            <dd className="text-right font-medium text-slate-900">
              {selectedFund ? displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, locale) : '—'}
            </dd>
            <dt className="text-slate-500">{t('confirm.mode')}</dt>
            <dd className="text-right font-medium text-slate-900">{t(`modes.${mode}`)}</dd>
            <dt className="text-slate-500">{t('confirm.from')}</dt>
            <dd className="text-right font-medium text-slate-900">{fromPm?.label ?? '—'}</dd>
            <dt className="text-slate-500">{t('confirm.to')}</dt>
            <dd className="text-right font-medium text-slate-900">{toPm?.label ?? '—'}</dd>
            <dt className="text-slate-500">{t('confirm.date')}</dt>
            <dd className="text-right font-medium tabular-nums text-slate-900">{entryDate}</dd>
            {trimText(memo) && (
              <>
                <dt className="text-slate-500">{t('confirm.memo')}</dt>
                <dd className="text-right font-medium text-slate-900">{trimText(memo)}</dd>
              </>
            )}
            {attachments.length > 0 && (
              <>
                <dt className="text-slate-500">{t('confirm.attachments')}</dt>
                <dd className="text-right font-medium tabular-nums text-slate-900">{attachments.length}</dd>
              </>
            )}
          </dl>

          {serverErr && <ErrorState title={serverErr} />}

          <Button
            type="button"
            size="lg"
            data-testid="bank-confirm-btn"
            disabled={submitting}
            onClick={handleConfirmSubmit}
            className="w-full"
          >
            {submitting && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
            <span>{submitting ? t('confirm.submitting') : t('confirm.submit')}</span>
          </Button>
        </div>
      </BottomSheet>

      {/* Reverse Move BottomSheet */}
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
            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-semibold text-slate-900">
                  {revTarget.fromLabel} → {revTarget.toLabel}
                </p>
                <p className="text-xs tabular-nums text-slate-500">
                  {displayName({ name: revTarget.fundName, nameBn: revTarget.fundNameBn }, locale)} · {revTarget.entryDate}
                </p>
              </div>
              <Money value={revTarget.amount} locale={locale} kind="transfer" />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reverseReasonId} className="text-sm font-medium text-slate-800">
                {t('reverse.reasonLabel')}
              </label>
              <textarea
                id={reverseReasonId}
                rows={3}
                maxLength={500}
                data-testid="bank-reverse-reason-input"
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
              data-testid="bank-reverse-confirm-btn"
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
