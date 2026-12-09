import { ArrowLeftRight, BarChart3, Building2, CalendarCheck, Ellipsis, HandCoins, Home, Landmark, ListOrdered, MessageSquare, Package, Plus, QrCode, Settings, User, Users } from 'lucide-react';
import { WorkspaceLink } from '@/components/layout/workspace-link';
import { getTranslations } from 'next-intl/server';
import type { Ctx } from '@/db/repo';
import type { AppLocale } from '@/i18n/routing';
import { can } from '@/server/auth/rbac';
import type { TenantModules } from '@/server/tenants/presets';
import { WorkspaceMore, WorkspaceNavLink } from './workspace-nav';

import { BrandMark } from './brand-mark';

export interface NavCapabilities {
  pledges: boolean;
  loans: boolean;
  bank: boolean;
  transfers: boolean;
  feedback: boolean;
  settings: boolean;
}

export function navCapabilitiesFor(ctx: Ctx): NavCapabilities {
  return {
    pledges: can(ctx, 'donor.manage'),
    loans: can(ctx, 'entry.expense'),
    bank: can(ctx, 'entry.expense'),
    transfers: can(ctx, 'transfer.manage'),
    feedback: can(ctx, 'feedback.submit'),
    settings: can(ctx, 'fund.manage') || can(ctx, 'user.manage') || can(ctx, 'period.manage'),
  };
}

const primary = [
  { key: 'home', path: '', Icon: Home },
  { key: 'transactions', path: '/transactions', Icon: ListOrdered },
  { key: 'entry', path: '/entry', Icon: Plus },
  { key: 'reports', path: '/reports', Icon: BarChart3 },
] as const;

export async function BottomNav({ slug, role, capabilities, modules, locale }: {
  slug: string;
  role: 'inst_admin' | 'cashier' | 'collector';
  capabilities?: NavCapabilities;
  modules: TenantModules;
  locale: AppLocale;
}) {
  const t = await getTranslations();
  const base = `/${locale}/t/${slug}`;
  const isAdmin = role === 'inst_admin';
  const canManage = isAdmin || role === 'cashier';
  const caps: NavCapabilities = capabilities ?? {
    pledges: canManage,
    loans: canManage,
    bank: canManage,
    transfers: isAdmin,
    feedback: canManage,
    settings: isAdmin,
  };
  const primaryLinks = primary.map(({ key, path, Icon }) => ({
    key, href: base + path, Icon, label: t(`shell.nav.${key}`), nested: path !== '',
  }));
  const additional = [
    { key: 'donors', Icon: Users, label: t('shell.donors'), allowed: modules.donors },
    { key: 'pledges', Icon: CalendarCheck, label: t('shell.pledges'), allowed: caps.pledges && modules.pledges },
    { key: 'goods', Icon: Package, label: t('shell.goods'), allowed: modules.goods },
    { key: 'loans', Icon: HandCoins, label: t('shell.loans'), allowed: caps.loans && modules.loans },
    { key: 'bank', Icon: Landmark, label: t('shell.bank'), allowed: caps.bank },
    { key: 'payments', Icon: QrCode, label: t('shell.payments'), allowed: modules.online_pay },
    { key: 'receipt-books', Icon: ListOrdered, label: t('receiptBooks.title'), allowed: true },
    { key: 'transfers', Icon: ArrowLeftRight, label: t('shell.transfers'), allowed: caps.transfers && modules.transfers },
    { key: 'feedback', Icon: MessageSquare, label: t('feedback.title'), allowed: caps.feedback },
    { key: 'settings', Icon: Settings, label: t('shell.settings'), allowed: caps.settings },
  ].filter(({ allowed }) => allowed).map(({ key, Icon, label }) => ({ key, Icon, label, href: `${base}/${key}`, nested: true }));
  const moreLinks = [
    ...additional.filter(({ key }) => key === 'settings'),
    { key: 'profile', Icon: User, label: t('shell.profile'), href: `/${locale}/me` },
    ...additional.filter(({ key }) => key !== 'settings'),
    { key: 'create', Icon: Building2, label: t('me.createInstitution'), href: `/${locale}/institution/new` },
  ];

  return (
    <>
      <nav aria-label={t('shell.workspaceNav')} data-testid="bottom-nav"
        className="no-print pointer-events-none fixed inset-x-0 bottom-0 z-30 px-2 pb-[max(0.375rem,env(safe-area-inset-bottom))] lg:hidden">
        <ul className="pointer-events-auto mx-auto grid max-w-md grid-cols-5 items-stretch rounded-3xl border border-white/70 bg-white/85 px-1 shadow-[0_8px_30px_rgb(15_23_42/16%)] ring-1 ring-slate-900/5 backdrop-blur-xl">
          {primaryLinks.map(({ key, href, Icon, label, nested }) => (
            <li key={key} className="flex">
              <WorkspaceNavLink href={href} id={`nav-${key}`} nested={nested}
                className="group flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] transition-colors active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
                activeClass="font-semibold text-brand" inactiveClass="font-medium text-slate-600 hover:text-slate-900">
                {key === 'home' ? <BrandMark testId="nav-brand-mark" className="size-6 rounded-lg" /> : key === 'entry' ? (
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
                    className="flex h-full min-h-[5.25rem] w-full flex-col items-center justify-center gap-1.5 rounded-2xl border border-slate-200/70 bg-slate-50/75 p-2 text-center text-xs font-semibold leading-snug text-slate-800 hover:bg-brand-soft active:bg-brand-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
                    <span className="grid size-9 place-items-center rounded-xl bg-white text-brand shadow-xs">
                      <Icon aria-hidden="true" className="size-5" />
                    </span>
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
