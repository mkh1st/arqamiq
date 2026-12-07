'use client';

import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

interface NavLoadingState {
  loading: boolean;
  loadingLabel: string;
  startNavigation: (href: string) => void;
}

const NavLoadingContext = createContext<NavLoadingState>({
  loading: false,
  loadingLabel: 'Loading...',
  startNavigation: () => {},
});

export function useNavLoading() {
  return useContext(NavLoadingContext);
}

export function NavLoadingProvider({ loadingLabel, children }: { loadingLabel: string; children: ReactNode }) {
  const pathname = usePathname();
  const [fromPath, setFromPath] = useState<string | null>(null);
  const loading = fromPath !== null && fromPath === pathname;

  const startNavigation = useCallback(
    (href: string) => {
      try {
        const url = new URL(href, window.location.origin);
        if (url.origin !== window.location.origin) return;
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return;
        if (url.pathname === pathname) {
          setFromPath(null);
          return;
        }
        setFromPath(pathname);
      } catch {
        // Ignore invalid URLs
      }
    },
    [pathname],
  );

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      if ((target.target && target.target !== '_self') || target.hasAttribute('download')) return;
      startNavigation(target.href);
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [startNavigation]);

  useEffect(() => {
    if (!loading) return;
    const clear = () => setFromPath(null);
    const timer = window.setTimeout(clear, 12_000);
    window.addEventListener('popstate', clear);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('popstate', clear);
    };
  }, [loading]);

  return (
    <NavLoadingContext.Provider value={{ loading, loadingLabel, startNavigation }}>
      {loading && (
        <div
          aria-hidden="true"
          data-testid="instant-nav-bar"
          className="no-print pointer-events-none fixed inset-x-0 top-14 z-40 h-0.5 overflow-hidden bg-brand/20"
        >
          <div className="nav-progress-bar h-full w-1/3 bg-brand" />
        </div>
      )}
      {children}
    </NavLoadingContext.Provider>
  );
}

export function NavLoadingContent({ children }: { children: ReactNode }) {
  const { loading, loadingLabel } = useNavLoading();
  if (!loading) return children;
  const bar = 'skeleton-placeholder rounded-md bg-slate-200';
  return (
    <div role="status" aria-busy="true" aria-label={loadingLabel} data-testid="instant-nav-skeleton" className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <div aria-hidden="true" className={`h-7 w-44 ${bar}`} />
      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div aria-hidden="true" className="size-10 shrink-0 skeleton-placeholder rounded-full bg-slate-200" />
            <div className="flex flex-1 flex-col gap-2">
              <div aria-hidden="true" className={`h-4 w-2/3 ${bar}`} />
              <div aria-hidden="true" className={`h-3 w-1/3 ${bar}`} />
            </div>
            <div aria-hidden="true" className={`h-5 w-16 shrink-0 ${bar}`} />
          </div>
        ))}
      </div>
    </div>
  );
}
