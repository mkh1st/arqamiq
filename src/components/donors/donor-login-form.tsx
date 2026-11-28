'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Link } from '@/i18n/navigation';
import { donorSignInAction } from '@/server/donors/portal-actions';

const FIELD_KEYS = ['required', 'invalidSlug', 'invalidCode', 'invalidPin'] as const;
const keyOf = (m?: string) => ((FIELD_KEYS as readonly string[]).includes(m ?? '') ? m! : 'required');

export function DonorLoginForm({ initialSlug = '' }: { initialSlug?: string }) {
  const t = useTranslations('donorPortal.login');
  const [state, formAction, pending] = useActionState(donorSignInAction, null);
  const [showPin, setShowPin] = useState(false);
  const uid = useId();

  const err = (field: string) => {
    const code = state?.fieldErrors?.[field]?.[0];
    return code ? t(`fieldErrors.${keyOf(code)}`) : null;
  };

  const bannerCode = state?.code && state.code !== 'INVALID_INPUT' ? state.code : null;
  const minutes = Math.max(1, Math.ceil((state?.retryAfterSec ?? 60) / 60));

  return (
    <form action={formAction} noValidate className="flex flex-col gap-4">
      {bannerCode && (
        <div
          role="alert"
          data-testid="donor-login-alert"
          className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900"
        >
          {bannerCode === 'LOCKED' || bannerCode === 'RATE_LIMITED'
            ? t(`errors.${bannerCode}`, { minutes })
            : t(`errors.${bannerCode}`)}
        </div>
      )}

      <div>
        <label htmlFor={`${uid}-slug`} className="mb-1 block text-sm font-medium text-slate-900">
          {t('slugLabel')}
        </label>
        <Input
          id={`${uid}-slug`}
          data-testid="donor-login-slug"
          name="slug"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={64}
          defaultValue={state?.values?.slug ?? initialSlug}
          aria-invalid={err('slug') ? true : undefined}
          aria-describedby={err('slug') ? `${uid}-slug-err` : `${uid}-slug-hint`}
          required
        />
        <p id={`${uid}-slug-hint`} className="mt-1 text-sm text-slate-500">
          {t('slugHint')}
        </p>
        {err('slug') && (
          <p id={`${uid}-slug-err`} data-testid="donor-login-slug-err" className="mt-1 text-sm text-rose-700">
            {err('slug')}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${uid}-donorCode`} className="mb-1 block text-sm font-medium text-slate-900">
          {t('donorCodeLabel')}
        </label>
        <Input
          id={`${uid}-donorCode`}
          data-testid="donor-login-code"
          name="donorCode"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          maxLength={24}
          placeholder="D-0001"
          defaultValue={state?.values?.donorCode ?? ''}
          aria-invalid={err('donorCode') ? true : undefined}
          aria-describedby={err('donorCode') ? `${uid}-donorCode-err` : `${uid}-donorCode-hint`}
          required
        />
        <p id={`${uid}-donorCode-hint`} className="mt-1 text-sm text-slate-500">
          {t('donorCodeHint')}
        </p>
        {err('donorCode') && (
          <p id={`${uid}-donorCode-err`} data-testid="donor-login-code-err" className="mt-1 text-sm text-rose-700">
            {err('donorCode')}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${uid}-pin`} className="mb-1 block text-sm font-medium text-slate-900">
          {t('pinLabel')}
        </label>
        <div className="flex gap-2">
          <Input
            id={`${uid}-pin`}
            data-testid="donor-login-pin"
            name="pin"
            type={showPin ? 'text' : 'password'}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            aria-invalid={err('pin') ? true : undefined}
            aria-describedby={err('pin') ? `${uid}-pin-err` : `${uid}-pin-hint`}
            required
          />
          <Button
            type="button"
            variant="outline"
            data-testid="donor-login-pin-toggle"
            className="h-12 w-12 shrink-0 px-0"
            aria-pressed={showPin}
            aria-label={showPin ? t('hidePin') : t('showPin')}
            onClick={() => setShowPin((s) => !s)}
          >
            {showPin ? <EyeOff aria-hidden="true" className="size-5" /> : <Eye aria-hidden="true" className="size-5" />}
          </Button>
        </div>
        <p id={`${uid}-pin-hint`} className="mt-1 text-sm text-slate-500">
          {t('pinHint')}
        </p>
        {err('pin') && (
          <p id={`${uid}-pin-err`} data-testid="donor-login-pin-err" className="mt-1 text-sm text-rose-700">
            {err('pin')}
          </p>
        )}
      </div>

      <Button
        type="submit"
        data-testid="donor-login-submit"
        className="h-12 w-full text-base"
        disabled={pending}
        aria-busy={pending}
      >
        {pending ? t('pending') : t('submit')}
      </Button>

      <div className="text-center">
        <Link
          href="/login"
          className="inline-flex min-h-11 items-center text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-slate-900"
        >
          {t('staffLogin')}
        </Link>
      </div>
    </form>
  );
}
