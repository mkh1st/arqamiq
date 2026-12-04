'use client';

import { AttachmentPicker, type UploadedAttachment } from '@/components/upload/attachment-picker';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { newIdempotencyKey, parseAmountSafe } from '@/components/entry/entry-helpers';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { trimText } from '@/lib/text';
import { reverseEntryAction } from '@/server/ledger/actions';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import type {
  LoanAccountBalanceDto,
  LoanFundOptionDto,
  LoanItemDto,
  LoanPartyOptionDto,
  LoanPaymentMethodOptionDto,
} from '@/server/ledger/loan';
import { collectLoanAction, giveLoanAction, receiveLoanAction, repayLoanAction } from '@/server/ledger/loan-actions';

const KNOWN_LEDGER_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function availableBalanceFor(
  accountBalances: readonly LoanAccountBalanceDto[],
  fundId: string,
  pm: LoanPaymentMethodOptionDto | undefined,
): number {
  if (!pm || !fundId) return 0;
  if (pm.type === 'cash') {
    return accountBalances.find((a) => a.fundId === fundId && a.type === 'asset_cash')?.balance ?? 0;
  }
  return accountBalances.find((a) => a.fundId === fundId && a.paymentMethodId === pm.id)?.balance ?? 0;
}

export function OpenLoanSheet({
  open,
  direction,
  onClose,
  slug,
  locale,
  today,
  minDate,
  funds,
  parties,
  paymentMethods,
  accountBalances,
  onSuccess,
}: {
  open: boolean;
  direction: 'borrow' | 'lend';
  onClose: () => void;
  slug: string;
  locale: 'bn' | 'en';
  today: string;
  minDate: string;
  funds: readonly LoanFundOptionDto[];
  parties: readonly LoanPartyOptionDto[];
  paymentMethods: readonly LoanPaymentMethodOptionDto[];
  accountBalances: readonly LoanAccountBalanceDto[];
  onSuccess: (message: string) => void;
}) {
  const t = useTranslations('loans');
  const tShell = useTranslations('shell');
  const tLedgerErr = useTranslations('errors.ledger');

  const fundSelectId = useId();
  const partySelectId = useId();
  const pmSelectId = useId();
  const principalInputId = useId();
  const dateInputId = useId();
  const dueInputId = useId();
  const noteInputId = useId();

  const defaultFundId = funds.find((f) => f.isDefault)?.id ?? funds[0]?.id ?? '';
  const defaultPartyId = parties[0]?.id ?? '';
  const defaultPmId = paymentMethods.find((pm) => pm.type === 'cash')?.id ?? paymentMethods[0]?.id ?? '';

  const [fundId, setFundId] = useState(defaultFundId);
  const [partyId, setPartyId] = useState(defaultPartyId);
  const [pmId, setPmId] = useState(defaultPmId);
  const [principalRaw, setPrincipalRaw] = useState('');
  const [entryDate, setEntryDate] = useState(today);
  const [dueOn, setDueOn] = useState('');
  const [note, setNote] = useState('');
  const [uploading, setUploading] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveFundId = funds.some((f) => f.id === fundId) ? fundId : defaultFundId;
  const effectivePartyId = parties.some((p) => p.id === partyId) ? partyId : defaultPartyId;
  const effectivePmId = paymentMethods.some((pm) => pm.id === pmId) ? pmId : defaultPmId;
  const selectedPm = paymentMethods.find((pm) => pm.id === effectivePmId);
  const availBalance = availableBalanceFor(accountBalances, effectiveFundId, selectedPm);

  const handleClose = () => {
    if (pending || uploading) return;
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || uploading) return;
    setError(null);

    if (!effectiveFundId) {
      setError(t('validation.fundRequired'));
      return;
    }
    if (!effectivePartyId) {
      setError(t('validation.partyRequired'));
      return;
    }
    if (!effectivePmId) {
      setError(t('validation.methodRequired'));
      return;
    }

    const parsedAmt = parseAmountSafe(principalRaw);
    if (parsedAmt.error === 'required' || parsedAmt.poisha === null) {
      setError(
        parsedAmt.error === 'tooManyDecimals'
          ? t('validation.amountTooManyDecimals')
          : parsedAmt.error === 'tooLarge'
            ? t('validation.amountTooLarge')
            : parsedAmt.error === 'mustBePositive'
              ? t('validation.amountPositive')
              : parsedAmt.error === 'invalid'
                ? t('validation.amountInvalid')
                : t('validation.amountRequired'),
      );
      return;
    }

    setPending(true);
    try {
      const payload = {
        fundId: effectiveFundId,
        partyId: effectivePartyId,
        paymentMethodId: effectivePmId,
        principal: parsedAmt.poisha,
        entryDate: entryDate || today,
        dueOn: dueOn || null,
        note: trimText(note) || null,
        idempotencyKey: idemKey,
        attachments,
      };
      const res =
        direction === 'borrow'
          ? await receiveLoanAction(slug, payload)
          : await giveLoanAction(slug, payload);

      if (!res.ok) {
        const code = res.code as LedgerErrorCode;
        setError(KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code) : tLedgerErr('SERVER_ERROR'));
        return;
      }

      setPrincipalRaw('');
      setDueOn('');
      setNote('');
      setIdemKey(newIdempotencyKey());
      setAttachments([]);
      onSuccess(direction === 'borrow' ? t('form.borrowSuccess') : t('form.lendSuccess'));
    } catch {
      setError(tLedgerErr('SERVER_ERROR'));
    } finally {
      setPending(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={handleClose}
      title={direction === 'borrow' ? t('form.borrowTitle') : t('form.lendTitle')}
      description={direction === 'borrow' ? t('form.borrowDesc') : t('form.lendDesc')}
      closeLabel={tShell('close')}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5 pb-2">
        {error && <ErrorState title={error} />}

        <div className="flex flex-col gap-1">
          <label htmlFor={fundSelectId} className="text-sm font-medium text-slate-700">
            {t('form.fundLabel')}
          </label>
          <select
            id={fundSelectId}
            data-testid="loan-fund-select"
            value={effectiveFundId}
            onChange={(e) => setFundId(e.target.value)}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
          >
            {funds.map((f) => (
              <option key={f.id} value={f.id}>
                {displayName({ name: f.name, nameBn: f.nameBn }, locale)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={partySelectId} className="text-sm font-medium text-slate-700">
            {t('form.partyLabel')}
          </label>
          <select
            id={partySelectId}
            data-testid="loan-party-select"
            value={effectivePartyId}
            onChange={(e) => setPartyId(e.target.value)}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
          >
            {parties.map((p) => (
              <option key={p.id} value={p.id}>
                {displayName({ name: p.name, nameBn: p.nameBn }, locale)} ({t(`partyTypes.${p.type}`)})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={pmSelectId} className="text-sm font-medium text-slate-700">
            {t('form.methodLabel')}
          </label>
          <select
            id={pmSelectId}
            data-testid="loan-pm-select"
            value={effectivePmId}
            onChange={(e) => setPmId(e.target.value)}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
          >
            {paymentMethods.map((pm) => (
              <option key={pm.id} value={pm.id}>
                {pm.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-600">
            {t('form.availableBalance', { amount: formatTaka(availBalance, locale) })}
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={principalInputId} className="text-sm font-medium text-slate-700">
            {t('form.principalLabel')}
          </label>
          <input
            id={principalInputId}
            data-testid="loan-principal-input"
            type="text"
            inputMode="decimal"
            value={principalRaw}
            onChange={(e) => setPrincipalRaw(e.target.value)}
            placeholder={t('form.principalPlaceholder')}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={dateInputId} className="text-sm font-medium text-slate-700">
              {t('form.entryDateLabel')}
            </label>
            <input
              id={dateInputId}
              data-testid="loan-date-input"
              type="date"
              min={minDate}
              max={today}
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={dueInputId} className="text-sm font-medium text-slate-700">
              {t('form.dueOnLabel')}
            </label>
            <input
              id={dueInputId}
              data-testid="loan-due-input"
              type="date"
              value={dueOn}
              onChange={(e) => setDueOn(e.target.value)}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={noteInputId} className="text-sm font-medium text-slate-700">
            {t('form.noteLabel')}
          </label>
          <input
            id={noteInputId}
            data-testid="loan-note-input"
            type="text"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('form.notePlaceholder')}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
          />
        </div>

        <AttachmentPicker
          key={idemKey}
          slug={slug}
          entryKey={idemKey}
          disabled={pending}
          onUploadingChange={setUploading}
          onUploaded={(files) => setAttachments((current) => [...current, ...files])}
          maxFiles={1}
          onRemoved={(key) => setAttachments((current) => current.filter((file) => file.r2Key !== key))}
        />
        <div className="flex gap-2 pt-2">
          <Button type="button" variant="outline" size="lg" onClick={handleClose} disabled={pending} className="flex-1">
            {t('actions.close')}
          </Button>
          <Button type="submit" size="lg" data-testid="loan-open-submit" disabled={pending || uploading} className="flex-1">
            {pending && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            <span>
              {pending
                ? t('form.submitting')
                : direction === 'borrow'
                  ? t('form.submitBorrow')
                  : t('form.submitLend')}
            </span>
          </Button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function SettleLoanSheet({
  loan,
  onClose,
  slug,
  locale,
  today,
  minDate,
  paymentMethods,
  accountBalances,
  onSuccess,
}: {
  loan: LoanItemDto | null;
  onClose: () => void;
  slug: string;
  locale: 'bn' | 'en';
  today: string;
  minDate: string;
  paymentMethods: readonly LoanPaymentMethodOptionDto[];
  accountBalances: readonly LoanAccountBalanceDto[];
  onSuccess: (message: string) => void;
}) {
  const t = useTranslations('loans');
  const tShell = useTranslations('shell');
  const tLedgerErr = useTranslations('errors.ledger');

  const pmSelectId = useId();
  const amountInputId = useId();
  const dateInputId = useId();
  const memoInputId = useId();

  const defaultPmId = paymentMethods.find((pm) => pm.type === 'cash')?.id ?? paymentMethods[0]?.id ?? '';
  const [pmId, setPmId] = useState(defaultPmId);
  const [amountRaw, setAmountRaw] = useState('');
  const [entryDate, setEntryDate] = useState(today);
  const [memo, setMemo] = useState('');
  const [uploading, setUploading] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectivePmId = paymentMethods.some((pm) => pm.id === pmId) ? pmId : defaultPmId;
  const selectedPm = paymentMethods.find((pm) => pm.id === effectivePmId);
  const availBalance = loan ? availableBalanceFor(accountBalances, loan.fundId, selectedPm) : 0;

  const handleClose = () => {
    if (pending || uploading) return;
    setError(null);
    setAmountRaw('');
    setMemo('');
    onClose();
  };

  const handleFillFull = () => {
    if (!loan) return;
    const whole = Math.floor(loan.remainingAmount / 100);
    const frac = loan.remainingAmount % 100;
    setAmountRaw(frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!loan || pending || uploading) return;
    setError(null);

    if (!effectivePmId) {
      setError(t('validation.methodRequired'));
      return;
    }

    const parsedAmt = parseAmountSafe(amountRaw);
    if (parsedAmt.error === 'required' || parsedAmt.poisha === null) {
      setError(
        parsedAmt.error === 'tooManyDecimals'
          ? t('validation.amountTooManyDecimals')
          : parsedAmt.error === 'tooLarge'
            ? t('validation.amountTooLarge')
            : parsedAmt.error === 'mustBePositive'
              ? t('validation.amountPositive')
              : parsedAmt.error === 'invalid'
                ? t('validation.amountInvalid')
                : t('validation.amountRequired'),
      );
      return;
    }

    if (parsedAmt.poisha > loan.remainingAmount) {
      setError(t('validation.exceedsRemaining', { remaining: formatTaka(loan.remainingAmount, locale) }));
      return;
    }

    setPending(true);
    try {
      const payload = {
        loanId: loan.id,
        paymentMethodId: effectivePmId,
        amount: parsedAmt.poisha,
        entryDate: entryDate || today,
        memo: trimText(memo) || null,
        idempotencyKey: idemKey,
        attachments,
      };
      const res =
        loan.direction === 'borrow'
          ? await repayLoanAction(slug, payload)
          : await collectLoanAction(slug, payload);

      if (!res.ok) {
        const code = res.code as LedgerErrorCode;
        setError(KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code) : tLedgerErr('SERVER_ERROR'));
        return;
      }

      setAmountRaw('');
      setMemo('');
      setIdemKey(newIdempotencyKey());
      setAttachments([]);
      onSuccess(loan.direction === 'borrow' ? t('settleForm.repaySuccess') : t('settleForm.collectSuccess'));
    } catch {
      setError(tLedgerErr('SERVER_ERROR'));
    } finally {
      setPending(false);
    }
  };

  const isBorrow = loan?.direction === 'borrow';
  const remainingText = loan ? formatTaka(loan.remainingAmount, locale) : '';

  return (
    <BottomSheet
      open={loan !== null}
      onClose={handleClose}
      title={isBorrow ? t('settleForm.repayTitle') : t('settleForm.collectTitle')}
      description={
        loan
          ? isBorrow
            ? t('settleForm.repayDesc', { remaining: remainingText })
            : t('settleForm.collectDesc', { remaining: remainingText })
          : undefined
      }
      closeLabel={tShell('close')}
    >
      {loan && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5 pb-2">
          {error && <ErrorState title={error} />}

          <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-700">
            <span className="font-semibold text-slate-900">
              {displayName({ name: loan.partyName, nameBn: loan.partyNameBn }, locale)}
            </span>{' '}
            · {displayName({ name: loan.fundName, nameBn: loan.fundNameBn }, locale)}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={pmSelectId} className="text-sm font-medium text-slate-700">
              {t('settleForm.methodLabel')}
            </label>
            <select
              id={pmSelectId}
              data-testid="settle-pm-select"
              value={effectivePmId}
              onChange={(e) => setPmId(e.target.value)}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            >
              {paymentMethods.map((pm) => (
                <option key={pm.id} value={pm.id}>
                  {pm.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-600">
              {t('form.availableBalance', { amount: formatTaka(availBalance, locale) })}
            </p>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={amountInputId} className="text-sm font-medium text-slate-700">
                {t('settleForm.amountLabel')}
              </label>
              <button
                type="button"
                data-testid="settle-full-btn"
                onClick={handleFillFull}
                className="min-h-11 px-2 text-xs font-semibold text-brand underline underline-offset-4"
              >
                {t('settleForm.fullRemainingBtn', { amount: remainingText })}
              </button>
            </div>
            <input
              id={amountInputId}
              data-testid="settle-amount-input"
              type="text"
              inputMode="decimal"
              value={amountRaw}
              onChange={(e) => setAmountRaw(e.target.value)}
              placeholder="0"
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={dateInputId} className="text-sm font-medium text-slate-700">
              {t('settleForm.entryDateLabel')}
            </label>
            <input
              id={dateInputId}
              data-testid="settle-date-input"
              type="date"
              min={minDate}
              max={today}
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={memoInputId} className="text-sm font-medium text-slate-700">
              {t('settleForm.memoLabel')}
            </label>
            <input
              id={memoInputId}
              data-testid="settle-memo-input"
              type="text"
              maxLength={500}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            />
          </div>

          <AttachmentPicker
            key={idemKey}
            slug={slug}
            entryKey={idemKey}
            disabled={pending}
            onUploadingChange={setUploading}
            onUploaded={(files) => setAttachments((current) => [...current, ...files])}
            maxFiles={1}
            onRemoved={(key) => setAttachments((current) => current.filter((file) => file.r2Key !== key))}
          />
          <div className="flex gap-2 pt-2">
            <Button type="button" variant="outline" size="lg" onClick={handleClose} disabled={pending} className="flex-1">
              {t('actions.close')}
            </Button>
            <Button type="submit" size="lg" data-testid="loan-settle-submit" disabled={pending || uploading} className="flex-1">
              {pending && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
              <span>
                {pending
                  ? t('settleForm.submitting')
                  : isBorrow
                    ? t('settleForm.submitRepay')
                    : t('settleForm.submitCollect')}
              </span>
            </Button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}

export function ReverseLoanEntrySheet({
  target,
  onClose,
  slug,
  locale,
  onSuccess,
}: {
  target: { entryId: string; label: string; amount: number } | null;
  onClose: () => void;
  slug: string;
  locale: 'bn' | 'en';
  onSuccess: (message: string) => void;
}) {
  const t = useTranslations('loans');
  const tShell = useTranslations('shell');
  const tLedgerErr = useTranslations('errors.ledger');

  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    if (pending) return;
    setError(null);
    setReason('');
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!target || pending) return;
    setError(null);

    const cleaned = trimText(reason);
    if (!cleaned) {
      setError(t('reverse.reasonRequired'));
      return;
    }

    setPending(true);
    try {
      const res = await reverseEntryAction(slug, {
        entryId: target.entryId,
        reason: cleaned,
        idempotencyKey: idemKey,
      });
      if (!res.ok) {
        const code = res.code as LedgerErrorCode;
        setError(KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code) : tLedgerErr('SERVER_ERROR'));
        return;
      }

      setReason('');
      setIdemKey(newIdempotencyKey());
      onSuccess(t('reverse.success'));
    } catch {
      setError(tLedgerErr('SERVER_ERROR'));
    } finally {
      setPending(false);
    }
  };

  return (
    <BottomSheet
      open={target !== null}
      onClose={handleClose}
      title={t('reverse.title')}
      description={t('reverse.desc')}
      closeLabel={tShell('close')}
    >
      {target && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5 pb-2">
          {error && <ErrorState title={error} />}

          <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-700">
            <span className="font-semibold text-slate-900">{target.label}</span> ·{' '}
            <span className="tabular-nums font-medium">{formatTaka(target.amount, locale)}</span>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={reasonId} className="text-sm font-medium text-slate-700">
              {t('reverse.reasonLabel')}
            </label>
            <input
              id={reasonId}
              data-testid="loan-reverse-reason"
              type="text"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('reverse.reasonPlaceholder')}
              className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
            />
          </div>

          <div className="flex gap-2 pt-2">
            <Button type="button" variant="outline" size="lg" onClick={handleClose} disabled={pending} className="flex-1">
              {t('actions.close')}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              size="lg"
              data-testid="loan-reverse-submit"
              disabled={pending}
              className="flex-1"
            >
              {pending && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
              <span>{pending ? t('reverse.submitting') : t('reverse.submit')}</span>
            </Button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}
