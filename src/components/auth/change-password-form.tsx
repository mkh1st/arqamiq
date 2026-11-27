'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { changePasswordAction } from '@/server/auth/actions';

export function ChangePasswordForm() {
  const t = useTranslations('changePassword');
  const tAuth = useTranslations('auth.fields.password');
  const [state, formAction, pending] = useActionState(changePasswordAction, null);
  const [show, setShow] = useState(false);
  const uid = useId();

  return (
    <form action={formAction} noValidate className="flex flex-col gap-4">
      {state?.code && (
        <div role="alert" data-testid="change-pw-alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
          {t(`errors.${state.code}`)}
        </div>
      )}

      <div>
        <label htmlFor={`${uid}-current`} className="mb-1 block text-sm font-medium">
          {t('currentLabel')}
        </label>
        <div className="flex gap-2">
          <Input
            id={`${uid}-current`}
            name="currentPassword"
            type={show ? 'text' : 'password'}
            autoComplete="current-password"
            maxLength={128}
            required
          />
          <Button
            type="button"
            variant="outline"
            className="h-12 w-12 shrink-0 px-0"
            aria-pressed={show}
            aria-label={show ? tAuth('hide') : tAuth('show')}
            onClick={() => setShow((s) => !s)}
          >
            {show ? <EyeOff aria-hidden className="size-5" /> : <Eye aria-hidden className="size-5" />}
          </Button>
        </div>
      </div>

      <div>
        <label htmlFor={`${uid}-new`} className="mb-1 block text-sm font-medium">
          {t('newLabel')}
        </label>
        <Input
          id={`${uid}-new`}
          name="newPassword"
          type={show ? 'text' : 'password'}
          autoComplete="new-password"
          maxLength={128}
          required
        />
        <p className="mt-1 text-xs text-slate-600">{t('newHint')}</p>
      </div>

      <div>
        <label htmlFor={`${uid}-confirm`} className="mb-1 block text-sm font-medium">
          {t('confirmLabel')}
        </label>
        <Input
          id={`${uid}-confirm`}
          name="confirmPassword"
          type={show ? 'text' : 'password'}
          autoComplete="new-password"
          maxLength={128}
          required
        />
      </div>

      <Button type="submit" size="lg" disabled={pending} data-testid="change-pw-submit" className="mt-1 h-12 w-full text-base">
        {pending ? t('pending') : t('submit')}
      </Button>
    </form>
  );
}
