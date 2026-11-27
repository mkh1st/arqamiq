'use client';

import { Lock, Pencil, Plus, Power, ShieldAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { cn } from '@/lib/utils';
import { createFundAction, toggleFundActiveAction, updateFundAction } from '@/server/settings/actions';
import type { FundSettingsDto, SettingsErrorCode } from '@/server/settings/service';
import { resolveFieldError, validateCodeClient, validateNameClient } from './settings-helpers';

type FundSheetState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'edit'; fund: FundSettingsDto };

function sortFunds(list: FundSettingsDto[]): FundSettingsDto[] {
  return [...list].sort(
    (a, b) =>
      Number(b.isActive) - Number(a.isActive) ||
      Number(b.isDefault) - Number(a.isDefault) ||
      a.sortOrder - b.sortOrder ||
      a.code.localeCompare(b.code),
  );
}

export function FundsTab({
  slug,
  locale,
  writable,
  funds,
  setFunds,
  formatErr,
  onSuccess,
  onError,
}: {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  funds: FundSettingsDto[];
  setFunds: Dispatch<SetStateAction<FundSettingsDto[]>>;
  formatErr: (code: SettingsErrorCode) => string;
  onSuccess: (text: string) => void;
  onError: (code: SettingsErrorCode) => void;
}) {
  const t = useTranslations('settings');
  const [sheet, setSheet] = useState<FundSheetState>({ mode: 'closed' });
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [nameBn, setNameBn] = useState('');
  const [isRestricted, setIsRestricted] = useState(false);
  const [pending, setPending] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | undefined>();

  const openCreate = () => {
    setCode('');
    setName('');
    setNameBn('');
    setIsRestricted(false);
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'create' });
  };

  const openEdit = (fund: FundSettingsDto) => {
    setCode(fund.code);
    setName(fund.name);
    setNameBn(fund.nameBn ?? '');
    setIsRestricted(fund.isRestricted);
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'edit', fund });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending || sheet.mode === 'closed') return;

    const clientErrs: Record<string, string[]> = {};
    if (sheet.mode === 'create') {
      const codeErr = validateCodeClient(code);
      if (codeErr) clientErrs.code = [codeErr];
    }
    const nameErr = validateNameClient(name);
    if (nameErr) clientErrs.name = [nameErr];
    if (Object.keys(clientErrs).length > 0) {
      setFieldErrors(clientErrs);
      setFormErr(formatErr('INVALID_INPUT'));
      return;
    }

    setPending(true);
    setFormErr(null);
    setFieldErrors(undefined);

    const res =
      sheet.mode === 'create'
        ? await createFundAction(slug, { code, name, nameBn, isRestricted })
        : await updateFundAction(slug, { id: sheet.fund.id, name, nameBn, isRestricted });

    setPending(false);

    if (!res.ok) {
      setFieldErrors(res.fieldErrors);
      setFormErr(formatErr(res.code));
      return;
    }

    setFunds((prev) => {
      const exists = prev.some((f) => f.id === res.data.id);
      const next = exists ? prev.map((f) => (f.id === res.data.id ? res.data : f)) : [...prev, res.data];
      return sortFunds(next);
    });
    const savedMsg = sheet.mode === 'create' ? t('funds.savedCreated') : t('funds.savedUpdated');
    setSheet({ mode: 'closed' });
    onSuccess(savedMsg);
  };

  const handleToggleActive = async (fund: FundSettingsDto) => {
    if (!writable || togglingId) return;
    setTogglingId(fund.id);
    const res = await toggleFundActiveAction(slug, { id: fund.id, isActive: !fund.isActive });
    setTogglingId(null);
    if (!res.ok) {
      onError(res.code);
      return;
    }
    setFunds((prev) => sortFunds(prev.map((f) => (f.id === res.data.id ? res.data : f))));
    onSuccess(res.data.isActive ? t('funds.savedActivated') : t('funds.savedDeactivated'));
  };

  const isEditLocked = sheet.mode === 'edit' && sheet.fund.restrictionLocked;

  return (
    <section className="flex flex-col gap-4" aria-label={t('tabs.funds')}>
      <div className="flex justify-end">
        <Button
          type="button"
          size="lg"
          disabled={!writable}
          data-testid="add-fund-btn"
          onClick={openCreate}
          className="w-full sm:w-auto"
        >
          <Plus aria-hidden="true" className="size-4" />
          <span>{t('actions.addFund')}</span>
        </Button>
      </div>

      {funds.length === 0 ? (
        <EmptyState title={t('funds.empty')} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="funds-list">
          {funds.map((fund) => (
            <li
              key={fund.id}
              data-testid={`fund-card-${fund.code}`}
              className={cn(
                'flex flex-col gap-3 rounded-2xl border bg-white p-4 shadow-2xs sm:flex-row sm:items-center sm:justify-between',
                fund.isActive ? 'border-slate-200' : 'border-slate-200 bg-slate-50/70 opacity-80',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-semibold text-slate-900">{displayName(fund, locale)}</span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    {fund.code}
                  </span>
                  {fund.isDefault && (
                    <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                      {t('badges.default')}
                    </span>
                  )}
                  {fund.isRestricted && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                      <ShieldAlert aria-hidden="true" className="size-3.5" />
                      {t('badges.restricted')}
                    </span>
                  )}
                  <span
                    data-testid={`fund-status-${fund.code}`}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-xs font-medium',
                      fund.isActive ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200 text-slate-700',
                    )}
                  >
                    {fund.isActive ? t('badges.active') : t('badges.inactive')}
                  </span>
                </div>
                {fund.nameBn && locale === 'en' && (
                  <p className="mt-0.5 text-sm text-slate-600">{fund.nameBn}</p>
                )}
                {fund.nameBn && locale === 'bn' && fund.name !== fund.nameBn && (
                  <p className="mt-0.5 text-sm text-slate-600">{fund.name}</p>
                )}
                {fund.restrictionLocked && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-xs text-slate-600">
                    <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-amber-700" />
                    <span>{t('funds.restrictedLockedReason')}</span>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!writable}
                  data-testid={`edit-fund-${fund.code}`}
                  onClick={() => openEdit(fund)}
                  className="flex-1 sm:flex-none"
                >
                  <Pencil aria-hidden="true" className="size-4" />
                  <span>{t('actions.edit')}</span>
                </Button>
                <Button
                  type="button"
                  variant={fund.isActive ? 'outline' : 'secondary'}
                  disabled={!writable || togglingId === fund.id}
                  data-testid={`toggle-fund-${fund.code}`}
                  onClick={() => handleToggleActive(fund)}
                  className="flex-1 sm:flex-none"
                >
                  <Power aria-hidden="true" className="size-4" />
                  <span>{fund.isActive ? t('actions.deactivate') : t('actions.activate')}</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <BottomSheet
        open={sheet.mode !== 'closed'}
        onClose={() => !pending && setSheet({ mode: 'closed' })}
        title={sheet.mode === 'create' ? t('funds.sheetCreate') : t('funds.sheetEdit')}
        closeLabel={t('actions.close')}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4 pb-2">
          {formErr && (
            <div role="alert" data-testid="fund-form-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {formErr}
            </div>
          )}

          {sheet.mode === 'create' && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="fund-code" className="text-sm font-medium text-slate-800">
                {t('funds.codeLabel')}
              </label>
              <Input
                id="fund-code"
                name="code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="ZAKAT"
                aria-invalid={Boolean(fieldErrors?.code)}
                required
              />
              <p className="text-xs text-slate-600">{t('funds.codeHint')}</p>
              {resolveFieldError(fieldErrors, 'code', (k) => t(`fieldErrors.${k}`)) && (
                <p className="text-xs text-rose-700">{resolveFieldError(fieldErrors, 'code', (k) => t(`fieldErrors.${k}`))}</p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="fund-name" className="text-sm font-medium text-slate-800">
              {t('funds.nameLabel')}
            </label>
            <Input
              id="fund-name"
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={Boolean(fieldErrors?.name)}
              required
            />
            {resolveFieldError(fieldErrors, 'name', (k) => t(`fieldErrors.${k}`)) && (
              <p className="text-xs text-rose-700">{resolveFieldError(fieldErrors, 'name', (k) => t(`fieldErrors.${k}`))}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="fund-name-bn" className="text-sm font-medium text-slate-800">
              {t('funds.nameBnLabel')}
            </label>
            <Input
              id="fund-name-bn"
              name="nameBn"
              value={nameBn}
              onChange={(e) => setNameBn(e.target.value)}
              aria-invalid={Boolean(fieldErrors?.nameBn)}
            />
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                data-testid="fund-restricted-toggle"
                checked={isRestricted}
                disabled={isEditLocked || pending}
                onChange={(e) => setIsRestricted(e.target.checked)}
                className="size-5 rounded border-slate-300 accent-brand disabled:cursor-not-allowed disabled:opacity-60"
              />
              <span className="text-sm font-medium text-slate-900">{t('funds.restrictedLabel')}</span>
            </label>
            <p
              data-testid={isEditLocked ? 'fund-restricted-locked-reason' : 'fund-restricted-hint'}
              className={cn('text-xs leading-relaxed', isEditLocked ? 'font-medium text-amber-900' : 'text-slate-600')}
            >
              {isEditLocked ? t('funds.restrictedLockedReason') : t('funds.restrictedHint')}
            </p>
          </div>

          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={pending}
              onClick={() => setSheet({ mode: 'closed' })}
              className="flex-1"
            >
              {t('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={pending || !writable} data-testid="fund-save-btn" className="flex-1">
              {pending ? t('actions.saving') : t('actions.save')}
            </Button>
          </div>
        </form>
      </BottomSheet>
    </section>
  );
}
