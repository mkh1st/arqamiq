'use client';

import { Check, ChevronDown, Globe, LogOut, Plus, User } from 'lucide-react';
import { WorkspaceLink } from '@/components/layout/workspace-link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { AppLocale } from '@/i18n/routing';
import { signOutAction } from '@/server/auth/actions';

export interface BarInstitution {
  slug: string;
  label: string;
  roleLabel: string;
}

const item = 'flex min-h-12 w-full items-center gap-3 px-4 text-left text-base active:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand';

export function AppBar({ institutions, userName, locale, labels }: {
  institutions: BarInstitution[];
  userName: string;
  locale: AppLocale;
  labels: {
    menu: string;
    appName: string;
    language: string;
    institutions: string;
    noInstitutions: string;
    createInstitution: string;
    profile: string;
    logout: string;
  };
}) {
  const pathname = usePathname();
  const prefix = `/${locale}`;
  const route = pathname.slice(prefix.length);
  const other = locale === 'bn' ? 'en' : 'bn';
  // the menu is open only for the page it was opened on: navigating closes it with no effect needed
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === pathname;
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => setOpenPath((cur) => ((typeof v === 'function' ? v(cur === pathname) : v) ? pathname : null));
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
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-left font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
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
          <nav id="shell-menu" data-testid="shell-menu" aria-label={labels.menu} className="absolute inset-x-4 top-14 z-40 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
            <p className="px-4 pb-1 pt-2 text-sm text-slate-500">{labels.institutions}</p>
            {institutions.length === 0 && <p data-testid="shell-none" className="px-4 pb-2 text-slate-500">{labels.noInstitutions}</p>}
            <ul>
              {institutions.map((i) => (
                <li key={i.slug}>
                  <WorkspaceLink href={`${prefix}/t/${i.slug}`} aria-current={i.slug === slug ? 'page' : undefined} data-testid="shell-institution" className={item}>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{i.label}</span>
                      <span className="text-sm text-slate-500">{i.roleLabel}</span>
                    </span>
                    {i.slug === slug && <Check aria-hidden className="size-5 shrink-0 text-brand" />}
                  </WorkspaceLink>
                </li>
              ))}
            </ul>
            <WorkspaceLink href={`${prefix}/institution/new`} data-testid="shell-create" className={`${item} border-t border-slate-100`}>
              <Plus aria-hidden className="size-5" />
              {labels.createInstitution}
            </WorkspaceLink>
            <WorkspaceLink href={`${prefix}/me`} data-testid="shell-profile" className={item}>
              <User aria-hidden className="size-5" />
              <span className="flex min-w-0 flex-col">
                <span>{labels.profile}</span>
                <span className="truncate text-sm text-slate-500">{userName}</span>
              </span>
            </WorkspaceLink>
            <form action={signOutAction}>
              <button type="submit" data-testid="shell-signout" className={item}>
                <LogOut aria-hidden className="size-5" />
                {labels.logout}
              </button>
            </form>
          </nav>
        )}
      </div>
    </header>
  );
}
