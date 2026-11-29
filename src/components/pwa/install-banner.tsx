'use client';

import { Download, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { usePathname } from '@/i18n/navigation';

export function InstallBanner({ installing, onDismiss, onInstall }: {
  installing: boolean;
  onDismiss: () => void;
  onInstall: () => void;
}) {
  const t = useTranslations('pwa');
  const inWorkspace = /^\/t\//.test(usePathname());
  return (
    <aside
      data-testid="pwa-install-banner"
      aria-label={t('installTitle')}
      className={`no-print fixed inset-x-3 z-40 mx-auto max-w-md rounded-2xl border border-brand/20 bg-white p-3.5 shadow-lg pb-[calc(0.875rem+env(safe-area-inset-bottom))] lg:right-4 lg:left-auto lg:w-96 lg:pb-3.5 ${inWorkspace ? 'bottom-20 lg:bottom-4' : 'bottom-4'}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">{t('installTitle')}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{t('installDesc')}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="default"
              data-testid="pwa-install-button"
              disabled={installing}
              onClick={onInstall}
              className="min-h-11 px-4 text-sm"
            >
              <Download aria-hidden="true" className="size-4 shrink-0" />
              <span>{t('installButton')}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="default"
              data-testid="pwa-install-dismiss"
              onClick={onDismiss}
              className="min-h-11 px-3 text-sm text-slate-600"
            >
              {t('dismiss')}
            </Button>
          </div>
        </div>
        <button
          type="button"
          aria-label={t('dismiss')}
          onClick={onDismiss}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>
    </aside>
  );
}
