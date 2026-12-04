'use client';

import { Check, LogOut, Plus, User } from 'lucide-react';
import { signOutAction } from '@/server/auth/actions';
import type { AppBarLabels, BarInstitution } from './app-bar';
import { WorkspaceLink } from './workspace-link';

const item = 'flex min-h-12 w-full items-center gap-3 px-4 text-left text-base active:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand';

export function AppBarMenu({ institutions, userName, prefix, slug, labels }: {
  institutions: BarInstitution[];
  userName: string;
  prefix: string;
  slug?: string;
  labels: AppBarLabels;
}) {
  return (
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
  );
}
