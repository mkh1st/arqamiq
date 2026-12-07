'use client';

import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { changeOwnPasswordAction, type OwnPasswordState } from '@/server/auth/actions';

export function ChangeOwnPassword() {
  const t = useTranslations('me.password');
  const tAuth = useTranslations('auth.fields.password');
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState(false);
  const uid = useId();

  const [state, action, pending] = useActionState<OwnPasswordState, FormData>(async (prev, form) => {
    const res = await changeOwnPasswordAction(prev, form);
    if (res?.ok) {
      setOpen(false);
      setShow(false);
    }
    return res;
  }, null);

  return (
    <div className="grid gap-2">
      {!open ? (
        <Button
          type="button"
          variant="outline"
          data-testid="me-change-password-btn"
          onClick={() => setOpen(true)}
        >
          <KeyRound aria-hidden="true" className="size-4" />
          <span>{t('button')}</span>
        </Button>
      ) : (
        <form action={action} noValidate className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-3.5">
          <div>
            <label htmlFor={`${uid}-current`} className="mb-1 block text-sm font-medium text-slate-800">
              {t('currentLabel')}
            </label>
            <div className="flex gap-2">
              <Input
                id={`${uid}-current`}
                name="currentPassword"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                data-testid="me-pw-current"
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
            <label htmlFor={`${uid}-new`} className="mb-1 block text-sm font-medium text-slate-800">
              {t('newLabel')}
            </label>
            <Input
              id={`${uid}-new`}
              name="newPassword"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              data-testid="me-pw-new"
              maxLength={128}
              required
            />
            <p className="mt-1 text-xs text-slate-600">{t('newHint')}</p>
          </div>

          <div>
            <label htmlFor={`${uid}-confirm`} className="mb-1 block text-sm font-medium text-slate-800">
              {t('confirmLabel')}
            </label>
            <Input
              id={`${uid}-confirm`}
              name="confirmPassword"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              data-testid="me-pw-confirm"
              maxLength={128}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button type="submit" data-testid="me-pw-save" disabled={pending}>
              {pending ? t('saving') : t('save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setOpen(false);
                setShow(false);
              }}
            >
              {t('cancel')}
            </Button>
          </div>
        </form>
      )}

      {state && (state.ok || open) && (
        <p
          role={state.ok ? 'status' : 'alert'}
          aria-live="polite"
          data-testid="me-change-password-status"
          className={state.ok ? 'text-sm font-medium text-emerald-800' : 'text-sm font-medium text-rose-700'}
        >
          {state.ok ? t('saved') : t(`errors.${state.code}`)}
        </p>
      )}
    </div>
  );
}
