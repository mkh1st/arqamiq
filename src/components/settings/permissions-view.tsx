'use client';

import { AlertTriangle, CheckCircle2, Lock, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { EditableRole } from '@/server/auth/rbac';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';
import type { PermissionRowDto, RolePermissionsPageDataDto } from '@/server/settings/permissions';
import { resetRolePermissionsAction, updateRolePermissionAction } from '@/server/settings/permissions-actions';

const ROLES: readonly EditableRole[] = ['cashier', 'collector'];

export function PermissionsView({
  slug,
  initialData,
}: {
  slug: string;
  initialData: RolePermissionsPageDataDto;
}) {
  const t = useTranslations('settings.permissions');
  const tRoles = useTranslations('tenant.roles');
  const tSettings = useTranslations('settings');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const [data, setData] = useState<RolePermissionsPageDataDto>(initialData);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const rowMap = new Map(data.rows.map((r) => [r.capability, r]));
  const manageBooksRow = rowMap.get('receipt_book.manage');

  const handleToggle = async (
    row: PermissionRowDto,
    role: EditableRole,
    nextAllowed: boolean,
    nextUnconditional: boolean,
  ) => {
    if (!data.writable || row.locked || busyKey !== null) return;
    const key = `${row.capability}:${role}`;
    setBusyKey(key);
    setBanner(null);

    const res = await updateRolePermissionAction(slug, {
      role,
      capability: row.capability,
      allowed: nextAllowed,
      unconditional: nextUnconditional,
    });
    setBusyKey(null);

    if (!res.ok) {
      setBanner({ kind: 'error', text: tLedgerErr(res.code as LedgerErrorCode) });
      return;
    }
    setData(res.data);
    setBanner({ kind: 'success', text: t('savedBanner') });
    router.refresh();
  };

  const handleReset = async () => {
    if (!data.writable || !data.hasOverrides || busyKey !== null) return;
    setBusyKey('reset');
    setBanner(null);

    const res = await resetRolePermissionsAction(slug);
    setBusyKey(null);

    if (!res.ok) {
      setBanner({ kind: 'error', text: tLedgerErr(res.code as LedgerErrorCode) });
      return;
    }
    setData(res.data);
    setBanner({ kind: 'success', text: t('resetBanner') });
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      {!data.writable && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900">
          {tSettings('readOnlyNotice')}
        </div>
      )}

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          data-testid="permissions-banner"
          className={cn(
            'flex items-center gap-2 rounded-xl border p-3.5 text-sm font-medium',
            banner.kind === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-900'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900',
          )}
        >
          {banner.kind === 'error' ? (
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-expense" />
          ) : (
            <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-income" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-semibold text-slate-900">{t('adminRuleTitle')}</p>
          <p className="text-xs leading-relaxed text-slate-600">{t('adminRuleHint')}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="default"
          data-testid="permissions-reset-btn"
          disabled={!data.writable || !data.hasOverrides || busyKey !== null}
          onClick={handleReset}
          className="min-h-11 shrink-0 gap-1.5"
        >
          <RotateCcw aria-hidden="true" className="size-4" />
          <span>{busyKey === 'reset' ? t('resetting') : t('resetButton')}</span>
        </Button>
      </div>

      <section aria-label={t('tableLabel')} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className="hidden border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-600 md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)] md:gap-4">
          <span>{t('columns.capability')}</span>
          <span>{tRoles('cashier')}</span>
          <span>{tRoles('collector')}</span>
        </div>

        <ul className="divide-y divide-slate-200">
          {data.rows.map((row) => {
            const capKey = row.capability.replaceAll('.', '_');
            const capLabel = t(`capabilities.${capKey}.label`);
            const capDesc = t(`capabilities.${capKey}.description`);
            return (
              <li
                key={row.capability}
                data-testid={`perm-row-${row.capability}`}
                className="flex flex-col gap-3 p-4 md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-start md:gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{capLabel}</span>
                    {row.locked && (
                      <span
                        data-testid={`perm-locked-${row.capability}`}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                      >
                        <Lock aria-hidden="true" className="size-3" />
                        <span>{t('lockedBadge')}</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600">{capDesc}</p>
                  {row.capability === 'receipt_book.manage' && (
                    <p className="text-xs font-medium text-brand">{t('receiptBookImpliesNote')}</p>
                  )}
                </div>

                {ROLES.map((role) => {
                  const cell = row.roles[role];
                  const impliedByManage =
                    row.capability === 'receipt_book.view_all' && Boolean(manageBooksRow?.roles[role].allowed);
                  const checked = row.locked ? false : cell.allowed || impliedByManage;
                  const key = `${row.capability}:${role}`;
                  const isBusy = busyKey === key;
                  const roleLabel = tRoles(role);
                  const disabled = row.locked || !data.writable || busyKey !== null || impliedByManage;

                  return (
                    <div
                      key={role}
                      className="flex flex-col gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 md:border-0 md:bg-transparent md:p-0"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-700 md:hidden">{roleLabel}</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          aria-label={`${capLabel} — ${roleLabel}`}
                          data-testid={`perm-switch-${row.capability}-${role}`}
                          disabled={disabled}
                          onClick={() => handleToggle(row, role, !cell.allowed, cell.unconditional)}
                          className={cn(
                            'inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-60',
                            checked
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              'inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors',
                              checked ? 'bg-brand justify-end' : 'bg-slate-300 justify-start',
                            )}
                          >
                            <span className="size-4 rounded-full bg-white shadow-xs" />
                          </span>
                          <span>{isBusy ? t('saving') : checked ? t('stateAllowed') : t('stateDenied')}</span>
                        </button>
                      </div>

                      {impliedByManage && !cell.allowed && (
                        <p className="text-[11px] font-medium text-brand">{t('impliedByBookManage')}</p>
                      )}

                      {cell.supportsUnconditional && cell.allowed && cell.defaultCondition && (
                        <div className="flex flex-col gap-1">
                          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-700">
                            <input
                              type="checkbox"
                              data-testid={`perm-uncond-${row.capability}-${role}`}
                              disabled={!data.writable || busyKey !== null}
                              checked={cell.unconditional}
                              onChange={(e) => handleToggle(row, role, true, e.target.checked)}
                              className="size-4 rounded border-slate-300 accent-brand"
                            />
                            <span>
                              {cell.unconditional
                                ? t('unconditionalActive')
                                : t(`conditions.${cell.defaultCondition}`)}
                            </span>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
