'use client';

import { ArrowLeftRight, BarChart3, Building2, CalendarCheck, Ellipsis, HandCoins, Home, Landmark, ListOrdered, MessageSquare, Package, Paperclip, Plus, QrCode, Settings, User, Users } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Link, usePathname } from '@/i18n/navigation';
import { ALL_MODULES_ENABLED, type TenantModules } from '@/server/tenants/presets';
const BottomSheet = dynamic(() => import('./bottom-sheet').then((module) => module.BottomSheet));

const NAV_ITEMS = [
  { key: 'home', path: '', Icon: Home },
  { key: 'transactions', path: '/transactions', Icon: ListOrdered },
  { key: 'entry', path: '/entry', Icon: Plus, primary: true },
  { key: 'reports', path: '/reports', Icon: BarChart3 },
] as const;

export function BottomNav({
  slug,
  role,
  modules,
}: {
  slug: string;
  role: 'inst_admin' | 'cashier' | 'collector';
  modules?: TenantModules;
}) {
  const t = useTranslations();
  const pathname = usePathname();
  const [morePath, setMorePath] = useState<string | null>(null);
  const moreOpen = morePath === pathname;

  const base = `/t/${slug}`;
  const isActive = (suffix: string) => (suffix === '' ? pathname === base : pathname === `${base}${suffix}` || pathname.startsWith(`${base}${suffix}/`));
  const isAdmin = role === 'inst_admin';
  const isCashierOrAdmin = role === 'inst_admin' || role === 'cashier';
  const activeModules = modules ?? ALL_MODULES_ENABLED;
  const canManagePledges = isCashierOrAdmin && activeModules.pledges;
  const canManageLoans = isCashierOrAdmin && activeModules.loans;

  const sheetLink =
    'flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-base font-medium text-slate-800 hover:bg-slate-50 active:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand';

  return (
    <>
      {/* Mobile thumb-zone bottom bar (< 1024 px) */}
      <nav
        aria-label={t('shell.workspaceNav')}
        data-testid="bottom-nav"
        className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <ul className="mx-auto grid max-w-md grid-cols-5 items-stretch">
          {NAV_ITEMS.map(({ key, path, Icon, ...rest }) => {
            const active = isActive(path);
            const isPrimary = 'primary' in rest && rest.primary;
            return (
              <li key={key} className="flex">
                <Link
                  href={`${base}${path}`}
                  aria-current={active ? 'page' : undefined}
                  data-testid={`nav-${key}`}
                  className={[
                    'flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
                    active ? 'font-semibold text-brand' : 'font-medium text-slate-600 hover:text-slate-900',
                  ].join(' ')}
                >
                  {isPrimary ? (
                    <span className="flex size-8 items-center justify-center rounded-full bg-brand text-white shadow-xs">
                      <Icon aria-hidden="true" className="size-4" />
                    </span>
                  ) : (
                    <Icon aria-hidden="true" className={active ? 'size-5 stroke-[2.4]' : 'size-5'} />
                  )}
                  <span className="max-w-full truncate">{t(`shell.nav.${key}`)}</span>
                </Link>
              </li>
            );
          })}
          <li className="flex">
            <button
              type="button"
              aria-expanded={moreOpen}
              aria-haspopup="dialog"
              data-testid="nav-more"
              onClick={() => setMorePath(moreOpen ? null : pathname)}
              className={[
                'flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
                (activeModules.donors && pathname.startsWith(`${base}/donors`)) ||
                (canManagePledges && pathname.startsWith(`${base}/pledges`)) ||
                (activeModules.goods && pathname.startsWith(`${base}/goods`)) ||
                (canManageLoans && pathname.startsWith(`${base}/loans`)) ||
                (isCashierOrAdmin && pathname.startsWith(`${base}/bank`)) ||
                (isCashierOrAdmin && isActive('/feedback')) ||
                (activeModules.online_pay && pathname.startsWith(`${base}/payments`)) ||
                pathname.startsWith(`${base}/uploads`) ||
                (activeModules.transfers && pathname.startsWith(`${base}/transfers`)) ||
                pathname.startsWith(`${base}/settings`) ||
                moreOpen
                  ? 'font-semibold text-brand'
                  : 'font-medium text-slate-600 hover:text-slate-900',
              ].join(' ')}
            >
              <Ellipsis aria-hidden="true" className="size-5" />
              <span className="max-w-full truncate">{t('shell.nav.more')}</span>
            </button>
          </li>
        </ul>
      </nav>

      {/* Desktop progressive sidebar (>= 1024 px) */}
      <aside
        aria-label={t('shell.workspaceNav')}
        data-testid="desktop-sidebar"
        className="no-print hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:gap-1 lg:border-r lg:border-slate-200 lg:bg-slate-50/70 lg:p-4"
      >
        {NAV_ITEMS.map(({ key, path, Icon }) => {
          const active = isActive(path);
          return (
            <Link
              key={key}
              href={`${base}${path}`}
              aria-current={active ? 'page' : undefined}
              data-testid={`side-${key}`}
              className={[
                'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                active
                  ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                  : 'font-medium text-slate-700 hover:bg-slate-100',
              ].join(' ')}
            >
              <Icon aria-hidden="true" className="size-5 shrink-0" />
              <span>{t(`shell.nav.${key}`)}</span>
            </Link>
          );
        })}
        {activeModules.donors && (
          <Link
            href={`${base}/donors`}
            aria-current={isActive('/donors') ? 'page' : undefined}
            data-testid="side-donors"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/donors')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <Users aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.donors')}</span>
          </Link>
        )}
        {canManagePledges && (
          <Link
            href={`${base}/pledges`}
            aria-current={isActive('/pledges') ? 'page' : undefined}
            data-testid="side-pledges"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/pledges')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <CalendarCheck aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.pledges')}</span>
          </Link>
        )}
        {activeModules.goods && (
          <Link
            href={`${base}/goods`}
            aria-current={isActive('/goods') ? 'page' : undefined}
            data-testid="side-goods"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/goods')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <Package aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.goods')}</span>
          </Link>
        )}
        {canManageLoans && (
          <Link
            href={`${base}/loans`}
            aria-current={isActive('/loans') ? 'page' : undefined}
            data-testid="side-loans"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/loans')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <HandCoins aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.loans')}</span>
          </Link>
        )}
        {isCashierOrAdmin && (
          <Link
            href={`${base}/bank`}
            aria-current={isActive('/bank') ? 'page' : undefined}
            data-testid="side-bank"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/bank')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <Landmark aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.bank')}</span>
          </Link>
        )}
        {activeModules.online_pay && (
          <Link
            href={`${base}/payments`}
            aria-current={isActive('/payments') ? 'page' : undefined}
            data-testid="side-payments"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/payments')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <QrCode aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.payments')}</span>
          </Link>
        )}
        <Link
          href={`${base}/uploads`}
          aria-current={isActive('/uploads') ? 'page' : undefined}
          data-testid="side-uploads"
          className={[
            'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
            isActive('/uploads')
              ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
              : 'font-medium text-slate-700 hover:bg-slate-100',
          ].join(' ')}
        >
          <Paperclip aria-hidden="true" className="size-5 shrink-0" />
          <span>{t('shell.uploads')}</span>
        </Link>
        {isAdmin && activeModules.transfers && (
          <Link
            href={`${base}/transfers`}
            aria-current={isActive('/transfers') ? 'page' : undefined}
            data-testid="side-transfers"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/transfers')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <ArrowLeftRight aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.transfers')}</span>
          </Link>
        )}
        {isCashierOrAdmin && (
          <Link
            href={`${base}/feedback`}
            aria-current={isActive('/feedback') ? 'page' : undefined}
            data-testid="side-feedback"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/feedback') ? 'border border-brand/20 bg-brand-soft font-semibold text-brand' : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <MessageSquare aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('feedback.title')}</span>
          </Link>
        )}
        {isAdmin && (
          <Link
            href={`${base}/settings`}
            aria-current={isActive('/settings') ? 'page' : undefined}
            data-testid="side-settings"
            className={[
              'flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              isActive('/settings')
                ? 'border border-brand/20 bg-brand-soft font-semibold text-brand'
                : 'font-medium text-slate-700 hover:bg-slate-100',
            ].join(' ')}
          >
            <Settings aria-hidden="true" className="size-5 shrink-0" />
            <span>{t('shell.settings')}</span>
          </Link>
        )}
      </aside>

      {moreOpen && <BottomSheet
        open={moreOpen}
        onClose={() => setMorePath(null)}
        title={t('shell.moreTitle')}
        closeLabel={t('shell.close')}
      >
        <ul className="flex flex-col gap-1 pb-2">
          {activeModules.donors && (
            <li>
              <Link href={`${base}/donors`} onClick={() => setMorePath(null)} data-testid="more-donors" className={sheetLink}>
                <Users aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.donors')}</span>
              </Link>
            </li>
          )}
          {canManagePledges && (
            <li>
              <Link href={`${base}/pledges`} onClick={() => setMorePath(null)} data-testid="more-pledges" className={sheetLink}>
                <CalendarCheck aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.pledges')}</span>
              </Link>
            </li>
          )}
          {activeModules.goods && (
            <li>
              <Link href={`${base}/goods`} onClick={() => setMorePath(null)} data-testid="more-goods" className={sheetLink}>
                <Package aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.goods')}</span>
              </Link>
            </li>
          )}
          {canManageLoans && (
            <li>
              <Link href={`${base}/loans`} onClick={() => setMorePath(null)} data-testid="more-loans" className={sheetLink}>
                <HandCoins aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.loans')}</span>
              </Link>
            </li>
          )}
          {isCashierOrAdmin && (
            <li>
              <Link href={`${base}/bank`} onClick={() => setMorePath(null)} data-testid="more-bank" className={sheetLink}>
                <Landmark aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.bank')}</span>
              </Link>
            </li>
          )}
          {activeModules.online_pay && (
            <li>
              <Link href={`${base}/payments`} onClick={() => setMorePath(null)} data-testid="more-payments" className={sheetLink}>
                <QrCode aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.payments')}</span>
              </Link>
            </li>
          )}
          <li>
            <Link href={`${base}/uploads`} onClick={() => setMorePath(null)} data-testid="more-uploads" className={sheetLink}>
              <Paperclip aria-hidden="true" className="size-5 text-brand" />
              <span>{t('shell.uploads')}</span>
            </Link>
          </li>
          {isAdmin && activeModules.transfers && (
            <li>
              <Link href={`${base}/transfers`} onClick={() => setMorePath(null)} data-testid="more-transfers" className={sheetLink}>
                <ArrowLeftRight aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.transfers')}</span>
              </Link>
            </li>
          )}
          {isCashierOrAdmin && (
            <li>
              <Link href={`${base}/feedback`} onClick={() => setMorePath(null)} data-testid="more-feedback" className={sheetLink}>
                <MessageSquare aria-hidden="true" className="size-5 text-brand" />
                <span>{t('feedback.title')}</span>
              </Link>
            </li>
          )}
          {isAdmin && (
            <li>
              <Link href={`${base}/settings`} onClick={() => setMorePath(null)} data-testid="more-settings" className={sheetLink}>
                <Settings aria-hidden="true" className="size-5 text-brand" />
                <span>{t('shell.settings')}</span>
              </Link>
            </li>
          )}
          <li>
            <Link href="/me" onClick={() => setMorePath(null)} data-testid="more-profile" className={sheetLink}>
              <User aria-hidden="true" className="size-5 text-slate-600" />
              <span>{t('shell.profile')}</span>
            </Link>
          </li>
          <li>
            <Link href="/institution/new" onClick={() => setMorePath(null)} data-testid="more-create" className={sheetLink}>
              <Building2 aria-hidden="true" className="size-5 text-slate-600" />
              <span>{t('me.createInstitution')}</span>
            </Link>
          </li>
        </ul>
      </BottomSheet>}
    </>
  );
}
