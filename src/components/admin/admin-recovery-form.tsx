'use client';

import { useActionState, useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PlatformTenantAdminSummary } from '@/db/repo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { resetInstAdminPasswordAction, type AdminRecoveryResult } from '@/server/admin/actions';

export function AdminRecoveryForm({
  tenantId,
  admins,
}: {
  tenantId: string;
  admins: readonly Pick<PlatformTenantAdminSummary, 'userId' | 'name' | 'mobile'>[];
}) {
  const t = useTranslations('adminConsole.recovery');
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [result, action, pending] = useActionState<AdminRecoveryResult | null, FormData>(
    resetInstAdminPasswordAction,
    null,
  );

  if (admins.length === 0) return null;

  async function handleCopy(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="w-full border-t border-slate-200 pt-3">
      <Button
        type="button"
        variant="ghost"
        size="lg"
        className="h-12 w-full justify-start gap-2 px-2 text-slate-800"
        data-testid={`platform-recovery-toggle-${tenantId}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <KeyRound aria-hidden="true" className="size-4 shrink-0" />
        <span>{t('toggle')}</span>
      </Button>

      {open && (
        <form action={action} className="mt-3 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <input type="hidden" name="tenantId" value={tenantId} />
          <p className="text-sm text-slate-700">{t('hint')}</p>

          {admins.length === 1 ? (
            <>
              <input type="hidden" name="targetUserId" value={admins[0]!.userId} />
              <p className="text-sm font-medium text-slate-900">
                {t('targetSingle', {
                  name: admins[0]!.name,
                  mobile: admins[0]!.mobile ?? '—',
                })}
              </p>
            </>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor={`recovery-admin-${tenantId}`} className="block text-sm font-medium text-slate-900">
                {t('targetLabel')}
              </label>
              <select
                id={`recovery-admin-${tenantId}`}
                name="targetUserId"
                required
                className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900"
              >
                {admins.map((a) => (
                  <option key={a.userId} value={a.userId}>
                    {a.mobile ? `${a.name} (${a.mobile})` : a.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor={`recovery-reason-${tenantId}`} className="block text-sm font-medium text-slate-900">
              {t('reasonLabel')}
            </label>
            <Input
              id={`recovery-reason-${tenantId}`}
              name="reason"
              required
              minLength={10}
              maxLength={500}
              placeholder={t('reasonPlaceholder')}
              className="h-12 bg-white text-base"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor={`recovery-password-${tenantId}`} className="block text-sm font-medium text-slate-900">
              {t('passwordLabel')}
            </label>
            <Input
              id={`recovery-password-${tenantId}`}
              name="password"
              type="password"
              required
              autoComplete="current-password"
              className="h-12 bg-white text-base"
            />
          </div>

          <Button
            type="submit"
            disabled={pending}
            className="h-12 w-full"
            data-testid={`platform-recovery-submit-${tenantId}`}
          >
            {pending ? t('submitting') : t('submit')}
          </Button>

          <div aria-live="polite" className="space-y-2">
            {result && !result.ok && (
              <p className="text-sm font-medium text-red-800">{t(`errors.${result.code}`)}</p>
            )}
            {result?.ok && (
              <div
                data-testid={`platform-recovery-result-${tenantId}`}
                className="space-y-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-950"
              >
                <p className="font-medium">{t('successNotice')}</p>
                <div className="flex items-center justify-between gap-2 rounded-md bg-white px-3 py-2 font-mono text-base font-bold tracking-wider text-slate-900">
                  <span data-testid={`platform-recovery-temp-${tenantId}`}>{result.tempPassword}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="min-h-11 min-w-11"
                    aria-label={t('copyLabel')}
                    onClick={() => void handleCopy(result.tempPassword)}
                  >
                    {copied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
