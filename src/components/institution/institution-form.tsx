'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SkeletonLine } from '@/components/ui/states';
import { Link } from '@/i18n/navigation';
import { createInstitutionAction, updateInstitutionAction } from '@/server/tenants/actions';
import { INSTITUTION_TYPES, type InstitutionType } from '@/server/tenants/presets';

const KEYS = ['required', 'invalid', 'tooLong', 'taken'] as const;
const keyOf = (m?: string) => ((KEYS as readonly string[]).includes(m ?? '') ? m! : 'invalid');

interface ProfileOptions {
  slug: string;
  name: string;
  nameBn: string | null;
  mobile: string;
  address: string;
  writable: boolean;
  saved: boolean;
  logos: { id: string; label: string }[];
  hasLogo: boolean;
  version: string;
}

export function InstitutionForm({ defaultMobile, profile }: { defaultMobile: string; profile?: ProfileOptions }) {
  const t = useTranslations('institution');
  const [state, formAction, pending] = useActionState(profile ? updateInstitutionAction.bind(null, profile.slug) : createInstitutionAction, null);
  // generated once per form mount: a double tap or a retry cannot create a second institution
  const [key] = useState(() => crypto.randomUUID());
  const [selectedType, setSelectedType] = useState<InstitutionType>(() =>
    state?.values?.type && (INSTITUTION_TYPES as readonly string[]).includes(state.values.type)
      ? (state.values.type as InstitutionType)
      : 'madrasah',
  );
  const uid = useId();
  const err = (f: string) => (state?.fieldErrors?.[f]?.[0] !== undefined ? t(`fieldErrors.${keyOf(state.fieldErrors[f]![0])}`) : null);
  const banner = state?.code && state.code !== 'INVALID_INPUT' ? state.code : null;

  const row = (name: 'name' | 'nameBn' | 'mobile' | 'email' | 'address' | 'slug', extra: React.ComponentProps<typeof Input>, hint = false) => (
    <div>
      <label htmlFor={`${uid}-${name}`} className="mb-1 block text-sm font-medium">{t(`fields.${name}.label`)}</label>
      <Input
        id={`${uid}-${name}`}
        name={name}
        defaultValue={state?.values?.[name] ?? (name === 'mobile' ? defaultMobile : name !== 'email' ? profile?.[name] ?? undefined : undefined)}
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
      {profile?.saved && !state && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{t('profile.saved')}</p>}
      {profile && !profile.writable && <p role="status" className="text-sm text-amber-800">{t('errors.TENANT_SUSPENDED')}</p>}
      {banner && (
        <div role="alert" data-testid="form-alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
          {t(`errors.${banner}`, { minutes: Math.max(1, Math.ceil((state?.retryAfterSec ?? 60) / 60)) })}
        </div>
      )}
      {profile
        ? <input type="hidden" name="version" value={state?.values?.version ?? profile.version} />
        : <input type="hidden" name="idempotencyKey" value={key} />}
      <fieldset disabled={pending || (profile && !profile.writable)} className="flex min-w-0 flex-col gap-4">
        {!profile && (
          <div>
            <label htmlFor={`${uid}-type`} className="mb-1 block text-sm font-medium">{t('fields.type.label')}</label>
            <select
              id={`${uid}-type`}
              name="type"
              data-testid="institution-type-select"
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value as InstitutionType)}
              aria-invalid={err('type') ? true : undefined}
              aria-describedby={[err('type') ? `${uid}-type-err` : '', `${uid}-type-hint`].filter(Boolean).join(' ')}
              className="min-h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {INSTITUTION_TYPES.map((typeKey) => (
                <option key={typeKey} value={typeKey}>{t(`types.${typeKey}`)}</option>
              ))}
            </select>
            <p id={`${uid}-type-hint`} className="mt-1 text-sm text-slate-500">{t(`typeHints.${selectedType}`)}</p>
            {err('type') && <p id={`${uid}-type-err`} className="mt-1 text-sm text-rose-700">{err('type')}</p>}
          </div>
        )}
        {row('name', { maxLength: 100, required: true, autoComplete: 'organization' })}
        {row('nameBn', { maxLength: 100, lang: 'bn' })}
        {row('mobile', { type: 'tel', inputMode: 'tel', maxLength: 30, required: true, autoComplete: 'tel' }, true)}
        {!profile && row('email', { type: 'email', maxLength: 254, autoCapitalize: 'none', autoComplete: 'email' })}
        {row('address', { maxLength: 300, required: true, autoComplete: 'street-address' })}
        {row('slug', { maxLength: profile ? 64 : 40, required: Boolean(profile), spellCheck: false, autoCapitalize: 'none', dir: 'ltr' }, !profile)}
        {profile && (
          <>
            <p className="-mt-2 text-sm text-slate-600">{t('profile.slugHint')}</p>
            <div>
              <label htmlFor={`${uid}-logo`} className="mb-1 block text-sm font-medium">{t('profile.logo')}</label>
              <select
                id={`${uid}-logo`}
                name="logoAttachmentId"
                defaultValue={state?.values?.logoAttachmentId ?? ''}
                aria-invalid={Boolean(err('logoAttachmentId'))}
                aria-describedby={err('logoAttachmentId') ? `${uid}-logo-error` : undefined}
                className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base"
              >
                <option value="">{t(profile.hasLogo ? 'profile.keepLogo' : 'profile.noLogo')}</option>
                {profile.hasLogo && <option value="remove">{t('profile.removeLogo')}</option>}
                {profile.logos.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
              {err('logoAttachmentId') && <p id={`${uid}-logo-error`} className="mt-1 text-sm text-rose-700">{err('logoAttachmentId')}</p>}
              <Link href={`/t/${profile.slug}/uploads`} className="inline-flex min-h-11 items-center rounded text-sm text-brand underline underline-offset-4">{t('profile.uploadLogo')}</Link>
            </div>
          </>
        )}
        <Button type="submit" className="h-12 w-full text-base" disabled={pending || (profile && !profile.writable)} aria-busy={pending}>
          {profile ? t(pending ? 'profile.pending' : 'profile.submit') : t(pending ? 'pending' : 'submit')}
        </Button>
        {!profile && pending && (
          <div role="status" data-testid="institution-creating" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
            <p className="font-medium">{t('setupProgress')}</p>
            <div aria-hidden="true" className="mt-3 grid grid-cols-3 gap-2 motion-reduce:[&>*]:animate-none">
              <SkeletonLine className="h-8" />
              <SkeletonLine className="h-8" />
              <SkeletonLine className="h-8" />
            </div>
          </div>
        )}
      </fieldset>
    </form>
  );
}
