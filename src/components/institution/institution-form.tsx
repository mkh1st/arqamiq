'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createInstitutionAction } from '@/server/tenants/actions';

const KEYS = ['required', 'invalid', 'tooLong'] as const;
const keyOf = (m?: string) => ((KEYS as readonly string[]).includes(m ?? '') ? m! : 'invalid');

export function InstitutionForm({ defaultMobile }: { defaultMobile: string }) {
  const t = useTranslations('institution');
  const [state, formAction, pending] = useActionState(createInstitutionAction, null);
  // generated once per form mount: a double tap or a retry cannot create a second institution
  const [key] = useState(() => crypto.randomUUID());
  const uid = useId();
  const err = (f: string) => (state?.fieldErrors?.[f]?.[0] !== undefined ? t(`fieldErrors.${keyOf(state.fieldErrors[f]![0])}`) : null);
  const banner = state?.code && state.code !== 'INVALID_INPUT' ? state.code : null;

  const row = (name: 'name' | 'nameBn' | 'mobile' | 'email' | 'address', extra: React.ComponentProps<typeof Input>, hint = false) => (
    <div>
      <label htmlFor={`${uid}-${name}`} className="mb-1 block text-sm font-medium">{t(`fields.${name}.label`)}</label>
      <Input
        id={`${uid}-${name}`}
        name={name}
        defaultValue={state?.values?.[name] ?? (name === 'mobile' ? defaultMobile : undefined)}
        aria-invalid={err(name) ? true : undefined}
        aria-describedby={[err(name) ? `${uid}-${name}-err` : '', hint ? `${uid}-${name}-hint` : ''].filter(Boolean).join(' ') || undefined}
        {...extra}
      />
      {hint && <p id={`${uid}-${name}-hint`} className="mt-1 text-sm text-slate-500">{t(`fields.${name}.hint`)}</p>}
      {err(name) && <p id={`${uid}-${name}-err`} className="mt-1 text-sm text-rose-700">{err(name)}</p>}
    </div>
  );

  return (
    <form action={formAction} noValidate className="flex flex-col gap-4">
      {banner && (
        <div role="alert" data-testid="form-alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
          {t(`errors.${banner}`, { minutes: Math.max(1, Math.ceil((state?.retryAfterSec ?? 60) / 60)) })}
        </div>
      )}
      <input type="hidden" name="idempotencyKey" value={key} />
      {row('name', { maxLength: 100, required: true, autoComplete: 'organization' })}
      {row('nameBn', { maxLength: 100, lang: 'bn' })}
      {row('mobile', { type: 'tel', inputMode: 'tel', maxLength: 30, required: true, autoComplete: 'tel' }, true)}
      {row('email', { type: 'email', maxLength: 254, autoCapitalize: 'none', autoComplete: 'email' })}
      {row('address', { maxLength: 300, required: true, autoComplete: 'street-address' })}
      <Button type="submit" className="h-12 w-full text-base" disabled={pending} aria-busy={pending}>
        {pending ? t('pending') : t('submit')}
      </Button>
    </form>
  );
}
