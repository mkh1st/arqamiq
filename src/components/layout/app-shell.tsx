'use client';

import type { ReactNode } from 'react';
import { usePathname } from '@/i18n/navigation';
import { AppBar, type BarInstitution } from './app-bar';
import { BottomNav } from './bottom-nav';

/**
 * Signed-in application shell:
 * - Sticky top AppBar stays a direct sibling so body sticky positioning works on tall pages.
 * - Inside `/t/[slug]/*`, shows desktop sidebar (>= 1024px) and mobile BottomNav (< 1024px).
 */
export function AppShell({
  institutions,
  userName,
  children,
}: {
  institutions: BarInstitution[];
  userName: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const slug = /^\/t\/([^/]+)/.exec(pathname)?.[1];
  const activeInstitution = slug ? institutions.find((i) => i.slug === slug) : undefined;

  if (!activeInstitution || !slug) {
    return (
      <>
        <AppBar institutions={institutions} userName={userName} />
        {children}
      </>
    );
  }

  return (
    <>
      <AppBar institutions={institutions} userName={userName} />
      <div className="mx-auto flex w-full max-w-5xl pb-20 lg:pb-6">
        <BottomNav slug={slug} role={activeInstitution.role} modules={activeInstitution.modules} />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </>
  );
}
