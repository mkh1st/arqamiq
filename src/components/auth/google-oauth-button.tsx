'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function GoogleOAuthButton({ mode, locale }: { mode: 'login' | 'signup'; locale: 'bn' | 'en' }) {
  const t = useTranslations('auth');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function startGoogle() {
    setPending(true);
    setFailed(false);
    try {
      const res = await fetch('/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          callbackURL: `/${locale}/login`,
          newUserCallbackURL: `/${locale}/login`,
          errorCallbackURL: `/${locale}/${mode}`,
        }),
      });
      if (!res.ok) {
        setFailed(true);
        setPending(false);
        return;
      }
      const data = (await res.json()) as { url?: unknown };
      if (typeof data.url === 'string' && data.url.startsWith('https://')) {
        window.location.assign(data.url);
        return;
      }
      setFailed(true);
    } catch {
      setFailed(true);
    }
    setPending(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-xs text-slate-500">
        <span className="h-px flex-1 bg-slate-200" aria-hidden="true" />
        <span>{t('google.or')}</span>
        <span className="h-px flex-1 bg-slate-200" aria-hidden="true" />
      </div>
      <Button
        type="button"
        variant="outline"
        className="h-12 w-full gap-2.5 text-base"
        data-testid="google-oauth-btn"
        disabled={pending}
        aria-busy={pending}
        onClick={startGoogle}
      >
        <GoogleMark />
        <span>{pending ? t('pending') : t('google.continue')}</span>
      </Button>
      {failed && (
        <p role="alert" data-testid="google-oauth-client-error" className="text-sm text-rose-700">
          {t('errors.SERVER_ERROR')}
        </p>
      )}
    </div>
  );
}
