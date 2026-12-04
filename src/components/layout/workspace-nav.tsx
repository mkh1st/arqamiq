'use client';

import { WorkspaceLink } from '@/components/layout/workspace-link';
import { usePathname } from 'next/navigation';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';

import { createPortal } from 'react-dom';

const BottomSheet = lazy(() => import('./bottom-sheet').then((module) => ({ default: module.BottomSheet })));

function matches(pathname: string, href: string, nested = true) {
  return pathname === href || (nested && pathname.startsWith(`${href}/`));
}

export function WorkspaceNavLink({
  href,
  id,
  nested,
  className,
  activeClass,
  inactiveClass,
  children,
}: {
  href: string;
  id: string;
  nested: boolean;
  className: string;
  activeClass: string;
  inactiveClass: string;
  children: ReactNode;
}) {
  const active = matches(usePathname(), href, nested);
  return (
    <WorkspaceLink href={href} aria-current={active ? 'page' : undefined} data-testid={id}
      className={`${className} ${active ? activeClass : inactiveClass}`}>
      {children}
    </WorkspaceLink>
  );
}

export function WorkspaceMore({
  activeLinks,
  title,
  closeLabel,
  trigger,
  children,
}: {
  activeLinks: string[];
  title: string;
  closeLabel: string;
  trigger: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === pathname;
  const active = open || activeLinks.some((href) => matches(pathname, href));

  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia('(min-width: 64rem)');
    const closeOnDesktop = () => {
      if (desktop.matches) setOpenPath(null);
    };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, [open]);

  return (
    <>
      <button type="button" aria-expanded={open} aria-haspopup="dialog" data-testid="nav-more"
        onClick={() => setOpenPath(open ? null : pathname)}
        className={`flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand ${active ? 'font-semibold text-brand' : 'font-medium text-slate-600 hover:text-slate-900'}`}>
        {trigger}
      </button>
      {open && createPortal((
        <Suspense>
          <BottomSheet open docked className="rounded-t-[1.75rem] bg-white/95 backdrop-blur-xl" onClose={() => setOpenPath(null)} title={title} closeLabel={closeLabel}>
            <ul className="grid grid-cols-3 gap-2.5 pb-2 sm:grid-cols-4" onClick={(event) => {
              if (event.target instanceof Element && event.target.closest('a[href]')) setOpenPath(null);
            }}>
              {children}
            </ul>
          </BottomSheet>
        </Suspense>
      ), document.body)}
    </>
  );
}
