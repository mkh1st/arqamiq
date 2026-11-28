'use client';

import { Download, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/utils';

const VISIT_COUNT_KEY = 'aq_visit_count';
const SESSION_COUNTED_KEY = 'aq_visit_counted';
const DISMISSED_KEY = 'aq_install_dismissed';
const MIN_VISITS_FOR_PROMPT = 3;

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function readVisitCount(): number {
  try {
    const raw = window.localStorage.getItem(VISIT_COUNT_KEY);
    const parsed = Number.parseInt(raw ?? '0', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function recordSessionVisit(): number {
  try {
    const current = readVisitCount();
    if (window.sessionStorage.getItem(SESSION_COUNTED_KEY) === '1') {
      return current;
    }
    const next = current + 1;
    window.localStorage.setItem(VISIT_COUNT_KEY, String(next));
    window.sessionStorage.setItem(SESSION_COUNTED_KEY, '1');
    return next;
  } catch {
    return 0;
  }
}

function isInstallDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function isStandaloneMode(): boolean {
  try {
    const nav = window.navigator as Navigator & { standalone?: boolean };
    return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
  } catch {
    return false;
  }
}

/**
 * Registers the static-only service worker (`/sw.js`), tracks session visits,
 * and shows a mobile-first install banner after the 3rd visit when eligible.
 */
export function PwaManager() {
  const t = useTranslations('pwa');
  const pathname = usePathname();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const visits = recordSessionVisit();
    if (visits < MIN_VISITS_FOR_PROMPT || isInstallDismissed() || isStandaloneMode()) {
      return;
    }

    const onBeforeInstallPrompt = (event: Event) => {
      if (readVisitCount() < MIN_VISITS_FOR_PROMPT || isInstallDismissed() || isStandaloneMode()) {
        return;
      }
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  if (!deferredPrompt) {
    return null;
  }

  const inWorkspace = /^\/t\//.test(pathname);

  const handleDismiss = () => {
    try {
      window.localStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors (private browsing, etc.)
    }
    setDeferredPrompt(null);
  };

  const handleInstall = async () => {
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice.catch(() => null);
      if (choice?.outcome === 'dismissed') {
        try {
          window.localStorage.setItem(DISMISSED_KEY, '1');
        } catch {
          // Ignore storage errors
        }
      }
    } catch {
      // Ignore prompt errors
    } finally {
      setInstalling(false);
      setDeferredPrompt(null);
    }
  };

  return (
    <aside
      data-testid="pwa-install-banner"
      aria-label={t('installTitle')}
      className={cn(
        'no-print fixed inset-x-3 z-40 mx-auto max-w-md rounded-2xl border border-brand/20 bg-white p-3.5 shadow-lg pb-[calc(0.875rem+env(safe-area-inset-bottom))] lg:right-4 lg:left-auto lg:w-96 lg:pb-3.5',
        inWorkspace ? 'bottom-20 lg:bottom-4' : 'bottom-4',
      )}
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
              onClick={handleInstall}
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
              onClick={handleDismiss}
              className="min-h-11 px-3 text-sm text-slate-600"
            >
              {t('dismiss')}
            </Button>
          </div>
        </div>
        <button
          type="button"
          aria-label={t('dismiss')}
          onClick={handleDismiss}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>
    </aside>
  );
}
