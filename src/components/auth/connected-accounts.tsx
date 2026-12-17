'use client';

import { Link2, Unlink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { OAuthErrorKey } from '@/lib/oauth-error';
import { unlinkGoogleAction, type UnlinkGoogleState } from '@/server/auth/actions';

export interface ConnectedAccountsProps {
  locale: 'bn' | 'en';
  hasGoogle: boolean;
  hasCredential: boolean;
  allowGoogleLink: boolean;
  linkedBanner?: boolean;
  oauthError?: OAuthErrorKey | null;
}

export function ConnectedAccounts({
  locale,
  hasGoogle,
  hasCredential,
  allowGoogleLink,
  linkedBanner = false,
  oauthError = null,
}: ConnectedAccountsProps) {
  const t = useTranslations('me.google');
  const tAuthErr = useTranslations('auth.oauthErrors');
  const [linkPending, setLinkPending] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const [unlinkState, unlinkAction, unlinkPending] = useActionState<UnlinkGoogleState, FormData>(
    async () => unlinkGoogleAction(),
    null,
  );

  if (!allowGoogleLink && !hasGoogle) return null;

  async function startLink() {
    setLinkPending(true);
    setLinkFailed(false);
    try {
      const res = await fetch('/api/auth/link-social', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          callbackURL: `/${locale}/me?google=linked`,
          errorCallbackURL: `/${locale}/me`,
        }),
      });
      if (!res.ok) {
        setLinkFailed(true);
        setLinkPending(false);
        return;
      }
      const data = (await res.json()) as { url?: unknown };
      if (typeof data.url === 'string' && data.url.startsWith('https://')) {
        window.location.assign(data.url);
        return;
      }
      setLinkFailed(true);
    } catch {
      setLinkFailed(true);
    }
    setLinkPending(false);
  }

  return (
    <div className="grid gap-2 rounded-2xl border border-slate-200 bg-white p-3.5" data-testid="connected-google-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-slate-900">{t('title')}</span>
        <span
          data-testid="google-link-status"
          className={
            hasGoogle
              ? 'rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800'
              : 'rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600'
          }
        >
          {hasGoogle ? t('connected') : t('notConnected')}
        </span>
      </div>

      {linkedBanner && hasGoogle && (
        <p role="status" data-testid="google-linked-banner" className="text-sm font-medium text-emerald-800">
          {t('linkedBanner')}
        </p>
      )}

      {oauthError && (
        <p role="alert" data-testid="google-link-error" className="text-sm font-medium text-rose-700">
          {tAuthErr(oauthError)}
        </p>
      )}

      {linkFailed && (
        <p role="alert" className="text-sm font-medium text-rose-700">
          {t('linkFailed')}
        </p>
      )}

      {unlinkState && (
        <p
          role={unlinkState === 'unlinked' ? 'status' : 'alert'}
          aria-live="polite"
          data-testid="google-unlink-status"
          className={unlinkState === 'unlinked' ? 'text-sm font-medium text-emerald-800' : 'text-sm font-medium text-rose-700'}
        >
          {t(`unlinkResult.${unlinkState}`)}
        </p>
      )}

      {!hasGoogle && allowGoogleLink && (
        <Button
          type="button"
          variant="outline"
          data-testid="me-link-google-btn"
          disabled={linkPending}
          aria-busy={linkPending}
          onClick={startLink}
        >
          <Link2 aria-hidden="true" className="size-4" />
          <span>{linkPending ? t('linking') : t('linkButton')}</span>
        </Button>
      )}

      {hasGoogle && hasCredential && (
        <form action={unlinkAction}>
          <Button
            type="submit"
            variant="outline"
            className="w-full"
            data-testid="me-unlink-google-btn"
            disabled={unlinkPending}
            aria-busy={unlinkPending}
          >
            <Unlink aria-hidden="true" className="size-4" />
            <span>{unlinkPending ? t('unlinking') : t('unlinkButton')}</span>
          </Button>
        </form>
      )}

      {hasGoogle && !hasCredential && (
        <p data-testid="google-only-note" className="text-xs text-slate-600">
          {t('onlyMethod')}
        </p>
      )}
    </div>
  );
}
