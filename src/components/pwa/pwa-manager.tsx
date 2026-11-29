'use client';

import { lazy, Suspense, useEffect, useState } from 'react';
import type { InstallLabels } from './install-banner';

const InstallBanner = lazy(() => import('./install-banner').then((module) => ({ default: module.InstallBanner })));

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
export function PwaManager({ labels }: { labels: InstallLabels }) {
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
    <Suspense>
      <InstallBanner labels={labels} installing={installing} onDismiss={handleDismiss} onInstall={handleInstall} />
    </Suspense>
  );
}
