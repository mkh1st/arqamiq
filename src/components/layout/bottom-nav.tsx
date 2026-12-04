import { ArrowLeftRight, BarChart3, Building2, CalendarCheck, Ellipsis, HandCoins, Home, Landmark, ListOrdered, MessageSquare, Package, Paperclip, Plus, QrCode, Settings, User, Users } from 'lucide-react';
import { WorkspaceLink } from '@/components/layout/workspace-link';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import type { TenantModules } from '@/server/tenants/presets';
import { WorkspaceMore, WorkspaceNavLink } from './workspace-nav';

const primary = [
  { key: 'home', path: '', Icon: Home },
  { key: 'transactions', path: '/transactions', Icon: ListOrdered },
  { key: 'entry', path: '/entry', Icon: Plus },
  { key: 'reports', path: '/reports', Icon: BarChart3 },
] as const;

export async function BottomNav({ slug, role, modules, locale }: {
  slug: string;
  role: 'inst_admin' | 'cashier' | 'collector';
  modules: TenantModules;
  locale: AppLocale;
}) {
  const t = await getTranslations();
  const base = `/${locale}/t/${slug}`;
  const isAdmin = role === 'inst_admin';
  const canManage = isAdmin || role === 'cashier';
  const primaryLinks = primary.map(({ key, path, Icon }) => ({
    key, href: base + path, Icon, label: t(`shell.nav.${key}`), nested: path !== '',
  }));
  const additional = [
    { key: 'donors', Icon: Users, label: t('shell.donors'), allowed: modules.donors },
    { key: 'pledges', Icon: CalendarCheck, label: t('shell.pledges'), allowed: canManage && modules.pledges },
    { key: 'goods', Icon: Package, label: t('shell.goods'), allowed: modules.goods },
    { key: 'loans', Icon: HandCoins, label: t('shell.loans'), allowed: canManage && modules.loans },
    { key: 'bank', Icon: Landmark, label: t('shell.bank'), allowed: canManage },
    { key: 'payments', Icon: QrCode, label: t('shell.payments'), allowed: modules.online_pay },
    { key: 'uploads', Icon: Paperclip, label: t('shell.uploads'), allowed: true },
    { key: 'receipt-books', Icon: ListOrdered, label: t('receiptBooks.title'), allowed: true },
    { key: 'transfers', Icon: ArrowLeftRight, label: t('shell.transfers'), allowed: isAdmin && modules.transfers },
    { key: 'feedback', Icon: MessageSquare, label: t('feedback.title'), allowed: canManage },
    { key: 'settings', Icon: Settings, label: t('shell.settings'), allowed: isAdmin },
  ].filter(({ allowed }) => allowed).map(({ key, Icon, label }) => ({ key, Icon, label, href: `${base}/${key}`, nested: true }));
  const moreLinks = [
    ...additional,
    { key: 'profile', Icon: User, label: t('shell.profile'), href: `/${locale}/me` },
    { key: 'create', Icon: Building2, label: t('me.createInstitution'), href: `/${locale}/institution/new` },
  ];

  return (
    <>
      <nav aria-label={t('shell.workspaceNav')} data-testid="bottom-nav"
        className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)] lg:hidden">
        <ul className="mx-auto grid max-w-md grid-cols-5 items-stretch">
          {primaryLinks.map(({ key, href, Icon, label, nested }) => (
            <li key={key} className="flex">
              <WorkspaceNavLink href={href} id={`nav-${key}`} nested={nested}
                className="group flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
                activeClass="font-semibold text-brand" inactiveClass="font-medium text-slate-600 hover:text-slate-900">
                {key === 'entry' ? (
                  <span className="flex size-8 items-center justify-center rounded-full bg-brand text-white shadow-xs">
                    <Icon aria-hidden="true" className="size-4" />
                  </span>
                ) : <Icon aria-hidden="true" className="size-5 group-aria-[current=page]:stroke-[2.4]" />}
                <span className="max-w-full truncate">{label}</span>
              </WorkspaceNavLink>
            </li>
          ))}
          <li className="flex">
            <WorkspaceMore activeLinks={additional.map(({ href }) => href)} title={t('shell.moreTitle')} closeLabel={t('shell.close')}
              trigger={<><Ellipsis aria-hidden="true" className="size-5" /><span className="max-w-full truncate">{t('shell.nav.more')}</span></>}>
              {moreLinks.map(({ key, href, Icon, label }) => (
                <li key={key}>
                  <WorkspaceLink href={href} data-testid={`more-${key}`}
                    className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-base font-medium text-slate-800 hover:bg-slate-50 active:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
                    <Icon aria-hidden="true" className={key === 'profile' || key === 'create' ? 'size-5 text-slate-600' : 'size-5 text-brand'} />
                    <span>{label}</span>
                  </WorkspaceLink>
                </li>
              ))}
            </WorkspaceMore>
          </li>
        </ul>
      </nav>
      <aside aria-label={t('shell.workspaceNav')} data-testid="desktop-sidebar"
        className="no-print hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:gap-1 lg:border-r lg:border-slate-200 lg:bg-slate-50/70 lg:p-4">
        {[...primaryLinks, ...additional].map(({ key, href, Icon, label, nested }) => (
          <WorkspaceNavLink key={key} href={href} id={`side-${key}`} nested={nested}
            className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            activeClass="border border-brand/20 bg-brand-soft font-semibold text-brand" inactiveClass="font-medium text-slate-700 hover:bg-slate-100">
            <Icon aria-hidden="true" className="size-5 shrink-0" />
            <span>{label}</span>
          </WorkspaceNavLink>
        ))}
      </aside>
    </>
  );
}
