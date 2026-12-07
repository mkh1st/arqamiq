'use client';

import { ChevronDown, Globe } from 'lucide-react';
import { WorkspaceLink } from '@/components/layout/workspace-link';
import { BrandMark } from './brand-mark';
import { usePathname } from 'next/navigation';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { AppLocale } from '@/i18n/routing';

export interface BarInstitution {
  logoSrc?: string;
  slug: string;
  label: string;
  roleLabel: string;
}

const AppBarMenu = lazy(() => import('./app-bar-menu').then((module) => ({ default: module.AppBarMenu })));

export interface AppBarLabels {
  menu: string;
  appName: string;
  language: string;
  institutions: string;
  noInstitutions: string;
  createInstitution: string;
  profile: string;
  logout: string;
}

export function AppBar({ institutions, userName, locale, labels }: {
  institutions: BarInstitution[];
  userName: string;
  locale: AppLocale;
  labels: AppBarLabels;
}) {
  const pathname = usePathname();
  const prefix = `/${locale}`;
  const route = pathname.slice(prefix.length);
  const other = locale === 'bn' ? 'en' : 'bn';
  // the menu is open only for the page it was opened on: navigating closes it with no effect needed
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === pathname;
  const root = useRef<HTMLDivElement>(null);

  const slug = /^\/t\/([^/]+)/.exec(route)?.[1];
  const current = institutions.find((i) => i.slug === slug);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpenPath(null);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpenPath(null);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div ref={root} className="relative mx-auto flex h-14 max-w-3xl items-center gap-2 px-4">
        <button
          type="button"
          data-testid="shell-trigger"
          aria-expanded={open}
          aria-controls="shell-menu"
          aria-label={labels.menu}
          onClick={() => setOpenPath(open ? null : pathname)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-left font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <BrandMark testId="shell-brand-mark" src={current?.logoSrc} className="size-8 shrink-0 rounded-lg object-contain" />
          <span data-testid="shell-title" className="truncate">{current ? current.label : labels.appName}</span>
          <ChevronDown aria-hidden className={`size-5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        <WorkspaceLink
          href={`/${other}${route}`}
          lang={other}
          hrefLang={other}
          data-testid="shell-language"
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-slate-700 active:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <Globe aria-hidden className="size-4" />
          {labels.language}
        </WorkspaceLink>

        {open && (
          <Suspense>
            <AppBarMenu institutions={institutions} userName={userName} prefix={prefix} slug={slug} labels={labels} />
          </Suspense>
        )}
      </div>
    </header>
  );
}
