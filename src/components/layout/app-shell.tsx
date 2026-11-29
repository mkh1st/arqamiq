'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import { usePathname } from '@/i18n/navigation';
import { AppBar, type BarInstitution } from './app-bar';
import { BottomNav } from './bottom-nav';

const ImpersonationBanner = dynamic(() => import('@/components/admin/impersonation').then((module) => module.ImpersonationBanner));

/**
 * Signed-in application shell:
 * - Sticky top AppBar stays a direct sibling so body sticky positioning works on tall pages.
 * - Inside `/t/[slug]/*`, shows desktop sidebar (>= 1024px) and mobile BottomNav (< 1024px).
 */
export function AppShell({
  institutions,
  userName,
  access,
  children,
}: {
  institutions: BarInstitution[];
  userName: string;
  access?: { target?: string; mode?: 'read' | 'write' };
  children: ReactNode;
}) {
  const pathname = usePathname();
  const slug = /^\/t\/([^/]+)/.exec(pathname)?.[1];
  const activeInstitution = slug ? institutions.find((i) => i.slug === slug) : undefined;

  return (
    <>
      {access && <ImpersonationBanner target={access.target} mode={access.mode} />}
      <AppBar institutions={institutions} userName={userName} />
      {activeInstitution && slug ? (
        <div className="mx-auto flex w-full max-w-5xl pb-20 lg:pb-6">
          <BottomNav slug={slug} role={activeInstitution.role} modules={activeInstitution.modules} />
          <div className="min-w-0 flex-1">{children}</div>
        </div>
      ) : children}
    </>
  );
}
