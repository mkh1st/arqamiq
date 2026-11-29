'use client';

import { Download, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';

export interface InstallLabels {
  title: string;
  description: string;
  install: string;
  dismiss: string;
}

export function InstallBanner({ labels, installing, onDismiss, onInstall }: {
  labels: InstallLabels;
  installing: boolean;
  onDismiss: () => void;
  onInstall: () => void;
}) {
  const inWorkspace = /^\/(?:bn|en)\/t\//.test(usePathname());
  return (
    <aside
      data-testid="pwa-install-banner"
      aria-label={labels.title}
      className={`no-print fixed inset-x-3 z-40 mx-auto max-w-md rounded-2xl border border-brand/20 bg-white p-3.5 shadow-lg pb-[calc(0.875rem+env(safe-area-inset-bottom))] lg:right-4 lg:left-auto lg:w-96 lg:pb-3.5 ${inWorkspace ? 'bottom-20 lg:bottom-4' : 'bottom-4'}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">{labels.title}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{labels.description}</p>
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
              <span>{labels.install}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="default"
              data-testid="pwa-install-dismiss"
              onClick={onDismiss}
              className="min-h-11 px-3 text-sm text-slate-600"
            >
              {labels.dismiss}
            </Button>
          </div>
        </div>
        <button
          type="button"
          aria-label={labels.dismiss}
          onClick={onDismiss}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>
    </aside>
  );
}
