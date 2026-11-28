'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { elevateAccessAction, exitAccessAction, startAccessAction } from '@/server/admin/impersonation';

interface Target {
  tenantId: string;
  tenant: string;
  userId: string;
  user: string;
}

export function StartAccessForm({ targets }: { targets: Target[] }) {
  const t = useTranslations('adminAccess');
  const [state, submit, pending] = useActionState(startAccessAction, true);
  return (
    <form action={submit} className="grid max-w-lg gap-3 rounded-xl border p-4">
      <label className="grid gap-1">
        {t('member')}
        <select name="member" className="min-h-12 rounded-md border bg-white px-2" required>
          <option value="">{t('select')}</option>
          {targets.map((target) => {
            const key = `${target.tenantId}:${target.userId}`;
            return <option value={key} key={key}>{target.tenant} · {target.user}</option>;
          })}
        </select>
      </label>
      <label className="grid gap-1">
        {t('reason')}
        <Input name="reason" required minLength={10} maxLength={500} />
      </label>
      {!state && <p role="alert">{t('failed')}</p>}
      <Button disabled={pending} type="submit">{t('start')}</Button>
    </form>
  );
}

export function ImpersonationBanner({ target, mode }: { target?: string; mode?: 'read' | 'write' }) {
  const t = useTranslations('adminAccess');
  const [state, submit, pending] = useActionState(elevateAccessAction, true);
  return (
    <aside className="sticky top-0 z-50 border-b border-red-700 bg-red-50 px-4 py-2 text-red-950" aria-label={t('title')}>
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2">
        <p className="font-semibold">{target && mode ? t('banner', { target, mode: t(mode) }) : t('ended')}</p>
        <form action={exitAccessAction}>
          <Button type="submit" variant="outline">{t('exit')}</Button>
        </form>
        {mode === 'read' && (
          <details className="w-full">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('elevate')}</summary>
            <form action={submit} className="grid max-w-lg gap-2 pb-2">
              <label className="grid gap-1">
                {t('reason')}
                <Input name="reason" required minLength={10} maxLength={500} />
              </label>
              <label className="grid gap-1">
                {t('password')}
                <Input name="password" type="password" autoComplete="current-password" required maxLength={128} />
              </label>
              {!state && <p role="alert">{t('failed')}</p>}
              <Button type="submit" disabled={pending}>{t('confirm')}</Button>
            </form>
          </details>
        )}
      </div>
    </aside>
  );
}
