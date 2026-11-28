'use client';

import { Globe, LogOut, ShieldCheck } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { donorSignOutAction } from '@/server/donors/portal-actions';

export interface DonorPortalHeaderProps {
  institutionLabel: string | null;
  donorCode: string | null;
  isAuthenticated: boolean;
}

export function DonorPortalHeader({
  institutionLabel,
  donorCode,
  isAuthenticated,
}: DonorPortalHeaderProps) {
  const tCommon = useTranslations('common');
  const tPortal = useTranslations('donorPortal');
  const pathname = usePathname();
  const locale = useLocale();
  const other = locale === 'bn' ? 'en' : 'bn';

  return (
    <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex min-h-14 max-w-3xl items-center justify-between gap-2 px-4 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
            <ShieldCheck aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900" data-testid="donor-header-title">
              {institutionLabel ?? tCommon('appName')}
            </p>
            <p className="truncate text-xs text-slate-600">
              {donorCode ? `${tPortal('badge')} · ${donorCode}` : tPortal('badge')}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Link
            href={pathname}
            locale={other}
            lang={other}
            hrefLang={other}
            data-testid="donor-language-toggle"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            <Globe aria-hidden="true" className="size-4" />
            <span>{tCommon(`language.${other}`)}</span>
          </Link>

          {isAuthenticated && (
            <form action={donorSignOutAction}>
              <button
                type="submit"
                data-testid="donor-signout-btn"
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-100 active:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              >
                <LogOut aria-hidden="true" className="size-4" />
                <span>{tPortal('signOut')}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </header>
  );
}
