'use client';

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { PlatformSettingsDto } from '@/db/repo';
import { updatePlatformSettingsAction, type PlatformSettingsResult } from '@/server/admin/actions';

export function PlatformSettingsForm({ initialSettings }: { initialSettings: PlatformSettingsDto }) {
  const t = useTranslations('adminConsole.platformSettings');
  const [apkDownloadUrl, setApkDownloadUrl] = useState(initialSettings.apkDownloadUrl ?? '');
  const [inviteMessageBn, setInviteMessageBn] = useState(initialSettings.inviteMessageBn ?? '');
  const [inviteMessageEn, setInviteMessageEn] = useState(initialSettings.inviteMessageEn ?? '');
  const [result, action, pending] = useActionState<PlatformSettingsResult | null, FormData>(
    updatePlatformSettingsAction,
    null,
  );

  const errorMessage = (() => {
    if (!result || result.ok) return null;
    if (result.code === 'invalid' && result.fieldErrors?.apkDownloadUrl?.includes('invalidUrl')) {
      return t('errors.invalidUrl');
    }
    return t(`errors.${result.code}`);
  })();

  return (
    <form action={action} className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="space-y-1.5">
        <label htmlFor="platform-apk-url" className="block text-sm font-medium text-slate-900">
          {t('apkUrlLabel')}
        </label>
        <Input
          id="platform-apk-url"
          name="apkDownloadUrl"
          type="url"
          value={apkDownloadUrl}
          onChange={(e) => setApkDownloadUrl(e.target.value)}
          placeholder={t('apkUrlPlaceholder')}
          data-testid="platform-settings-apk-url"
          className="h-12 text-base"
        />
        <p className="text-xs text-slate-600">{t('apkUrlHelp')}</p>
      </div>

      <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
        {t('placeholdersHelp', { placeholders: '{name}, {login}, {credential}, {apk}, {loginUrl}' })}
      </p>

      <div className="space-y-1.5">
        <label htmlFor="platform-invite-bn" className="block text-sm font-medium text-slate-900">
          {t('inviteBnLabel')}
        </label>
        <textarea
          id="platform-invite-bn"
          name="inviteMessageBn"
          rows={5}
          value={inviteMessageBn}
          onChange={(e) => setInviteMessageBn(e.target.value)}
          data-testid="platform-settings-invite-bn"
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p className="text-xs text-slate-600">{t('inviteBnHelp')}</p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="platform-invite-en" className="block text-sm font-medium text-slate-900">
          {t('inviteEnLabel')}
        </label>
        <textarea
          id="platform-invite-en"
          name="inviteMessageEn"
          rows={5}
          value={inviteMessageEn}
          onChange={(e) => setInviteMessageEn(e.target.value)}
          data-testid="platform-settings-invite-en"
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p className="text-xs text-slate-600">{t('inviteEnHelp')}</p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button type="submit" disabled={pending} data-testid="platform-settings-submit" className="h-12 px-6 text-base">
          {pending ? t('saving') : t('save')}
        </Button>
        <div
          aria-live="polite"
          data-testid="platform-settings-status"
          className={result?.ok ? 'text-sm font-medium text-emerald-800' : 'text-sm font-medium text-red-800'}
        >
          {result?.ok ? t('saved') : errorMessage}
        </div>
      </div>
    </form>
  );
}
