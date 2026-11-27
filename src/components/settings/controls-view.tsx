'use client';

import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Landmark,
  Lock,
  ShieldAlert,
  Unlock,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { parseAmountSafe } from '@/components/entry/entry-helpers';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Money } from '@/components/ui/money';
import { displayName } from '@/lib/display-name';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { cn } from '@/lib/utils';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';
import {
  lockPeriodAction,
  postOpeningBalanceAction,
  toggleFundOverdraftAction,
  unlockPeriodAction,
  updateBackdateDaysAction,
} from '@/server/settings/period-actions';
import type { ControlFundDto, ControlPeriodLockDto, ControlsSettingsDto } from '@/server/settings/periods';

export function ControlsView({
  slug,
  locale,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  initialData: ControlsSettingsDto;
}) {
  const t = useTranslations('settings.controls');
  const tSettings = useTranslations('settings');
  const tLedgerErr = useTranslations('errors.ledger');
  const tUi = useTranslations('ui');
  const router = useRouter();

  const [locks, setLocks] = useState<ControlPeriodLockDto[]>(initialData.periodLocks);
  const [funds, setFunds] = useState<ControlFundDto[]>(initialData.funds);
  const [backdateDays, setBackdateDays] = useState(String(initialData.backdateDays));
  const [backdateReason, setBackdateReason] = useState('');
  const [backdatePending, setBackdatePending] = useState(false);

  const [newPeriod, setNewPeriod] = useState(initialData.today.slice(0, 7));
  const [lockPending, setLockPending] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Unlock BottomSheet
  const [unlockTarget, setUnlockTarget] = useState<string | null>(null);
  const [unlockReason, setUnlockReason] = useState('');
  const [unlockPending, setUnlockPending] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);

  // Overdraft BottomSheet
  const [odTarget, setOdTarget] = useState<ControlFundDto | null>(null);
  const [odReason, setOdReason] = useState('');
  const [odPending, setOdPending] = useState(false);
  const [odErr, setOdErr] = useState<string | null>(null);

  // Opening balance BottomSheet
  const [obTarget, setObTarget] = useState<ControlFundDto | null>(null);
  const [obAmount, setObAmount] = useState('');
  const [obDate, setObDate] = useState(initialData.today);
  const [obMemo, setObMemo] = useState('');
  const [obIdemKey, setObIdemKey] = useState(() => ulid());
  const [obPending, setObPending] = useState(false);
  const [obErr, setObErr] = useState<string | null>(null);

  const writable = initialData.writable;
  const errMsg = (code: LedgerErrorCode) => tLedgerErr(code);

  const handleLockPeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockPending || !writable) return;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(trimText(newPeriod))) {
      setBanner({ kind: 'error', text: t('fieldErrors.invalidPeriod') });
      return;
    }
    setLockPending(true);
    setBanner(null);
    const res = await lockPeriodAction(slug, { period: newPeriod });
    setLockPending(false);

    if (!res.ok) {
      setBanner({ kind: 'error', text: errMsg(res.code) });
      return;
    }
    setLocks((prev) => [res.data, ...prev].sort((a, b) => b.period.localeCompare(a.period)));
    setBanner({ kind: 'success', text: t('periods.lockedSuccess', { period: res.data.period }) });
    router.refresh();
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (unlockPending || !unlockTarget) return;
    if (trimText(unlockReason).length < 5) {
      setUnlockErr(t('fieldErrors.reasonTooShort'));
      return;
    }
    setUnlockPending(true);
    setUnlockErr(null);

    const res = await unlockPeriodAction(slug, { period: unlockTarget, reason: unlockReason });
    setUnlockPending(false);

    if (!res.ok) {
      setUnlockErr(errMsg(res.code));
      return;
    }

    setLocks((prev) => prev.filter((l) => l.period !== res.data.period));
    setUnlockTarget(null);
    setUnlockReason('');
    setBanner({ kind: 'success', text: t('periods.unlockedSuccess', { period: res.data.period }) });
    router.refresh();
  };

  const handleOverdraftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (odPending || !odTarget) return;
    if (trimText(odReason).length < 5) {
      setOdErr(t('fieldErrors.reasonTooShort'));
      return;
    }
    setOdPending(true);
    setOdErr(null);

    const res = await toggleFundOverdraftAction(slug, {
      fundId: odTarget.id,
      allowOverdraft: !odTarget.allowOverdraft,
      reason: odReason,
    });
    setOdPending(false);

    if (!res.ok) {
      setOdErr(errMsg(res.code));
      return;
    }

    setFunds((prev) =>
      prev.map((f) => (f.id === res.data.fundId ? { ...f, allowOverdraft: res.data.allowOverdraft } : f)),
    );
    setOdTarget(null);
    setOdReason('');
    setBanner({ kind: 'success', text: t('funds.overdraftSaved') });
    router.refresh();
  };

  const handleOpeningSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (obPending || !obTarget) return;
    const parsed = parseAmountSafe(obAmount);
    if (parsed.poisha === null || parsed.error) {
      setObErr(t('fieldErrors.invalidAmount'));
      return;
    }
    setObPending(true);
    setObErr(null);

    const res = await postOpeningBalanceAction(slug, {
      fundId: obTarget.id,
      amount: parsed.poisha,
      entryDate: obDate,
      memo: obMemo,
      idempotencyKey: obIdemKey,
    });
    setObPending(false);

    if (!res.ok) {
      setObErr(errMsg(res.code));
      return;
    }

    setFunds((prev) =>
      prev.map((f) =>
        f.id === res.data.fundId
          ? { ...f, hasEntries: true, liquidBalance: f.liquidBalance + (res.data.replay ? 0 : res.data.amount) }
          : f,
      ),
    );
    setObTarget(null);
    setObAmount('');
    setObMemo('');
    setObIdemKey(ulid());
    setBanner({ kind: 'success', text: t('funds.openingSaved') });
    router.refresh();
  };

  const handleBackdateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backdatePending || !writable) return;
    const days = Number(trimText(backdateDays));
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      setBanner({ kind: 'error', text: t('fieldErrors.invalidRange') });
      return;
    }
    if (trimText(backdateReason).length < 5) {
      setBanner({ kind: 'error', text: t('fieldErrors.reasonTooShort') });
      return;
    }

    setBackdatePending(true);
    setBanner(null);
    const res = await updateBackdateDaysAction(slug, { backdateDays: days, reason: backdateReason });
    setBackdatePending(false);

    if (!res.ok) {
      setBanner({ kind: 'error', text: errMsg(res.code) });
      return;
    }

    setBackdateReason('');
    setBanner({ kind: 'success', text: t('backdate.saved', { days: res.data.backdateDays }) });
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-6">
      {!writable && (
        <div
          role="status"
          data-testid="controls-readonly-notice"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <span>{tSettings('readOnlyNotice')}</span>
        </div>
      )}

      <div aria-live="polite">
        {banner && (
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            data-testid="controls-status-banner"
            className={cn(
              'flex items-start gap-2.5 rounded-xl border p-3.5 text-sm',
              banner.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900',
            )}
          >
            {banner.kind === 'error' ? (
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-expense" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-income" />
            )}
            <span>{banner.text}</span>
          </div>
        )}
      </div>

      {/* 1. Period Locks */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="flex items-start gap-2.5">
          <Lock aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t('periods.title')}</h2>
            <p className="text-xs text-slate-600">{t('periods.hint')}</p>
          </div>
        </div>

        <form onSubmit={handleLockPeriod} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex flex-1 flex-col gap-1">
            <label htmlFor="lock-period-month" className="text-xs font-medium text-slate-700">
              {t('periods.monthLabel')}
            </label>
            <Input
              id="lock-period-month"
              type="month"
              data-testid="lock-period-input"
              value={newPeriod}
              onChange={(e) => setNewPeriod(e.target.value)}
              disabled={!writable || lockPending}
              required
            />
          </div>
          <Button type="submit" size="lg" disabled={!writable || lockPending} data-testid="lock-period-btn" className="w-full sm:w-auto">
            <Lock aria-hidden="true" className="size-4" />
            <span>{lockPending ? t('periods.locking') : t('periods.lockBtn')}</span>
          </Button>
        </form>

        {locks.length === 0 ? (
          <p data-testid="period-locks-empty" className="text-sm text-slate-500">
            {t('periods.empty')}
          </p>
        ) : (
          <ul data-testid="period-locks-list" className="flex flex-col gap-2">
            {locks.map((pl) => (
              <li
                key={pl.period}
                data-testid={`locked-period-${pl.period}`}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5"
              >
                <span className="font-mono text-sm font-semibold text-slate-900">{pl.period}</span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!writable}
                  data-testid={`unlock-period-${pl.period}`}
                  onClick={() => {
                    setUnlockTarget(pl.period);
                    setUnlockReason('');
                    setUnlockErr(null);
                  }}
                >
                  <Unlock aria-hidden="true" className="size-4" />
                  <span>{t('periods.unlockBtn')}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 2. Fund Overdraft & Opening Balances */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="flex items-start gap-2.5">
          <Landmark aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t('funds.title')}</h2>
            <p className="text-xs text-slate-600">{t('funds.hint')}</p>
          </div>
        </div>

        <ul className="flex flex-col gap-3" data-testid="controls-funds-list">
          {funds.map((f) => {
            const isNegative = f.liquidBalance < 0;
            return (
              <li
                key={f.id}
                id={`fund-${f.code}`}
                tabIndex={-1}
                data-testid={`control-fund-${f.code}`}
                className="flex scroll-mt-20 flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 target:border-brand sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold text-slate-900">{displayName(f, locale)}</span>
                    <span className="rounded bg-white px-2 py-0.5 font-mono text-xs text-slate-700">{f.code}</span>
                    <span
                      data-testid={`fund-od-badge-${f.code}`}
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-xs font-medium',
                        f.allowOverdraft ? 'bg-amber-100 text-amber-900' : 'bg-slate-200 text-slate-700',
                      )}
                    >
                      {f.allowOverdraft ? t('funds.overdraftAllowed') : t('funds.overdraftBlocked')}
                    </span>
                    {isNegative && (
                      <span
                        data-testid={`control-negative-badge-${f.code}`}
                        className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800"
                      >
                        <ShieldAlert aria-hidden="true" className="size-3.5" />
                        <span>{t('funds.negativeBadge')}</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-1">
                    <Money
                      value={f.liquidBalance}
                      locale={locale}
                      kind={isNegative ? 'expense' : 'neutral'}
                      kindLabel={tUi('moneyKind.neutral')}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!writable}
                    data-testid={`toggle-od-btn-${f.code}`}
                    onClick={() => {
                      setOdTarget(f);
                      setOdReason('');
                      setOdErr(null);
                    }}
                    className="flex-1 sm:flex-none"
                  >
                    <span>{t('funds.toggleOverdraftBtn')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!writable || f.hasEntries || !f.isActive}
                    data-testid={`opening-bal-btn-${f.code}`}
                    onClick={() => {
                      setObTarget(f);
                      setObAmount('');
                      setObDate(initialData.today);
                      setObMemo('');
                      setObIdemKey(ulid());
                      setObErr(null);
                    }}
                    className="flex-1 sm:flex-none"
                  >
                    <span>{f.hasEntries ? t('funds.openingRecorded') : t('funds.openingBtn')}</span>
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {/* 3. Back-dating window */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="flex items-start gap-2.5">
          <CalendarClock aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t('backdate.title')}</h2>
            <p className="text-xs text-slate-600">{t('backdate.hint')}</p>
          </div>
        </div>

        <form onSubmit={handleBackdateSubmit} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="backdate-days-input" className="text-xs font-medium text-slate-700">
                {t('backdate.daysLabel')}
              </label>
              <Input
                id="backdate-days-input"
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                data-testid="backdate-days-input"
                value={backdateDays}
                onChange={(e) => setBackdateDays(e.target.value)}
                disabled={!writable || backdatePending}
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="backdate-reason-input" className="text-xs font-medium text-slate-700">
                {t('backdate.reasonLabel')}
              </label>
              <Input
                id="backdate-reason-input"
                data-testid="backdate-reason-input"
                value={backdateReason}
                onChange={(e) => setBackdateReason(e.target.value)}
                placeholder={t('backdate.reasonPlaceholder')}
                disabled={!writable || backdatePending}
                required
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="lg" disabled={!writable || backdatePending} data-testid="backdate-save-btn" className="w-full sm:w-auto">
              <span>{t('backdate.saveBtn')}</span>
            </Button>
          </div>
        </form>
      </section>

      {/* Unlock Period BottomSheet */}
      <BottomSheet
        open={Boolean(unlockTarget)}
        onClose={() => !unlockPending && setUnlockTarget(null)}
        title={unlockTarget ? t('periods.unlockSheetTitle', { period: unlockTarget }) : ''}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handleUnlockSubmit} className="flex flex-col gap-4 pb-2">
          {unlockErr && (
            <div role="alert" data-testid="unlock-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {unlockErr}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="unlock-reason-input" className="text-sm font-medium text-slate-800">
              {t('periods.unlockReasonLabel')}
            </label>
            <Input
              id="unlock-reason-input"
              data-testid="unlock-reason-input"
              value={unlockReason}
              onChange={(e) => setUnlockReason(e.target.value)}
              placeholder={t('periods.unlockReasonPlaceholder')}
              required
            />
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="lg" disabled={unlockPending} onClick={() => setUnlockTarget(null)} className="flex-1">
              {tSettings('actions.cancel')}
            </Button>
            <Button type="submit" variant="destructive" size="lg" disabled={unlockPending} data-testid="unlock-confirm-btn" className="flex-1">
              {t('periods.unlockConfirm')}
            </Button>
          </div>
        </form>
      </BottomSheet>

      {/* Overdraft Toggle BottomSheet */}
      <BottomSheet
        open={Boolean(odTarget)}
        onClose={() => !odPending && setOdTarget(null)}
        title={odTarget ? t('funds.overdraftSheetTitle', { fund: displayName(odTarget, locale) }) : ''}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handleOverdraftSubmit} className="flex flex-col gap-4 pb-2">
          {odErr && (
            <div role="alert" data-testid="od-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {odErr}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="od-reason-input" className="text-sm font-medium text-slate-800">
              {t('funds.overdraftReasonLabel')}
            </label>
            <Input
              id="od-reason-input"
              data-testid="od-reason-input"
              value={odReason}
              onChange={(e) => setOdReason(e.target.value)}
              placeholder={t('funds.overdraftReasonPlaceholder')}
              required
            />
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="lg" disabled={odPending} onClick={() => setOdTarget(null)} className="flex-1">
              {tSettings('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={odPending} data-testid="od-confirm-btn" className="flex-1">
              {odTarget?.allowOverdraft ? t('funds.overdraftActionDisable') : t('funds.overdraftActionEnable')}
            </Button>
          </div>
        </form>
      </BottomSheet>

      {/* Opening Balance BottomSheet */}
      <BottomSheet
        open={Boolean(obTarget)}
        onClose={() => !obPending && setObTarget(null)}
        title={obTarget ? t('funds.openingSheetTitle', { fund: displayName(obTarget, locale) }) : ''}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handleOpeningSubmit} className="flex flex-col gap-4 pb-2">
          {obErr && (
            <div role="alert" data-testid="ob-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {obErr}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ob-amount-input" className="text-sm font-medium text-slate-800">
              {t('funds.openingAmountLabel')}
            </label>
            <Input
              id="ob-amount-input"
              data-testid="ob-amount-input"
              inputMode="decimal"
              value={obAmount}
              onChange={(e) => setObAmount(e.target.value)}
              placeholder="1000"
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ob-date-input" className="text-sm font-medium text-slate-800">
              {t('funds.openingDateLabel')}
            </label>
            <Input
              id="ob-date-input"
              type="date"
              data-testid="ob-date-input"
              value={obDate}
              max={initialData.today}
              onChange={(e) => setObDate(e.target.value)}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ob-memo-input" className="text-sm font-medium text-slate-800">
              {t('funds.openingMemoLabel')}
            </label>
            <Input
              id="ob-memo-input"
              data-testid="ob-memo-input"
              value={obMemo}
              onChange={(e) => setObMemo(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="lg" disabled={obPending} onClick={() => setObTarget(null)} className="flex-1">
              {tSettings('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={obPending} data-testid="ob-submit-btn" className="flex-1">
              {t('funds.openingSubmit')}
            </Button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}
