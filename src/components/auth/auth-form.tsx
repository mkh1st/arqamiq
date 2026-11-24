'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { signInAction, signUpAction } from '@/server/auth/actions';

const KEYS = ['required', 'invalid', 'tooShort', 'tooLong'] as const;
const keyOf = (m?: string) => (KEYS as readonly string[]).includes(m ?? '') ? m! : 'invalid';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const t = useTranslations('auth');
  const [state, formAction, pending] = useActionState(mode === 'signup' ? signUpAction : signInAction, null);
  const [show, setShow] = useState(false);
  const uid = useId();
  const err = (f: string) => (state?.fieldErrors?.[f]?.[0] !== undefined ? t(`fieldErrors.${keyOf(state.fieldErrors[f]![0])}`) : null);
  const banner = state?.code && state.code !== 'INVALID_INPUT' ? state.code : null;

  const field = (name: 'name' | 'identifier' | 'password') => ({
    id: `${uid}-${name}`,
    'aria-invalid': err(name) ? true : undefined,
    'aria-describedby': [err(name) ? `${uid}-${name}-err` : '', name !== 'name' && !(name === 'password' && mode === 'login') ? `${uid}-${name}-hint` : ''].filter(Boolean).join(' ') || undefined,
  });
  const errEl = (name: string) => (err(name) ? <p id={`${uid}-${name}-err`} className="mt-1 text-sm text-rose-700">{err(name)}</p> : null);

  return (
    <form action={formAction} noValidate className="flex flex-col gap-4">
      {banner && (
        <div role="alert" data-testid="form-alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
          {t(`errors.${banner}`, { minutes: Math.max(1, Math.ceil((state?.retryAfterSec ?? 60) / 60)) })}
        </div>
      )}

      {mode === 'signup' && (
        <div>
          <label htmlFor={`${uid}-name`} className="mb-1 block text-sm font-medium">{t('fields.name.label')}</label>
          <Input {...field('name')} name="name" autoComplete="name" maxLength={100} defaultValue={state?.values?.name} required />
          {errEl('name')}
        </div>
      )}

      <div>
        <label htmlFor={`${uid}-identifier`} className="mb-1 block text-sm font-medium">{t('fields.identifier.label')}</label>
        <Input {...field('identifier')} name="identifier" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={254} defaultValue={state?.values?.identifier} required />
        <p id={`${uid}-identifier-hint`} className="mt-1 text-sm text-slate-500">{t('fields.identifier.hint')}</p>
        {errEl('identifier')}
      </div>

      <div>
        <label htmlFor={`${uid}-password`} className="mb-1 block text-sm font-medium">{t('fields.password.label')}</label>
        <div className="flex gap-2">
          <Input {...field('password')} name="password" type={show ? 'text' : 'password'} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} maxLength={128} required />
          <Button type="button" variant="outline" className="h-12 w-12 shrink-0 px-0" aria-pressed={show} aria-label={show ? t('fields.password.hide') : t('fields.password.show')} onClick={() => setShow((s) => !s)}>
            {show ? <EyeOff aria-hidden className="size-5" /> : <Eye aria-hidden className="size-5" />}
          </Button>
        </div>
        {mode === 'signup' && <p id={`${uid}-password-hint`} className="mt-1 text-sm text-slate-500">{t('fields.password.hintNew')}</p>}
        {errEl('password')}
      </div>

      <Button type="submit" className="h-12 w-full text-base" disabled={pending} aria-busy={pending}>
        {pending ? t('pending') : t(`${mode}.submit`)}
      </Button>
    </form>
  );
}
