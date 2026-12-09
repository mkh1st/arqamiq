'use client';

import { Building2, History, KeyRound, Layers, ShieldCheck, SlidersHorizontal, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/utils';

export interface SettingsNavVisibility {
  masterData: boolean;
  users: boolean;
  permissions: boolean;
  controls: boolean;
  modules: boolean;
  profile: boolean;
  audit: boolean;
}

export function SettingsNav({
  slug,
  visible,
}: {
  slug: string;
  visible?: Partial<SettingsNavVisibility>;
}) {
  const t = useTranslations('settings.nav');
  const pathname = usePathname();
  const base = `/t/${slug}/settings`;
  const isProfile = pathname === `${base}/profile`;
  const isAudit = pathname === `${base}/audit`;
  const isUsers = pathname === `${base}/users` || pathname.startsWith(`${base}/users/`);
  const isPermissions = pathname === `${base}/permissions` || pathname.startsWith(`${base}/permissions/`);
  const isControls = pathname === `${base}/controls` || pathname.startsWith(`${base}/controls/`);
  const isModules = pathname === `${base}/modules` || pathname.startsWith(`${base}/modules/`);

  const allLinks = [
    { key: 'masterData', href: base, label: t('masterData'), active: !isUsers && !isPermissions && !isControls && !isModules && !isProfile && !isAudit, Icon: Layers, testId: 'settings-nav-master' },
    { key: 'users', href: `${base}/users`, label: t('users'), active: isUsers, Icon: Users, testId: 'settings-nav-users' },
    { key: 'permissions', href: `${base}/permissions`, label: t('permissions'), active: isPermissions, Icon: KeyRound, testId: 'settings-nav-permissions' },
    { key: 'controls', href: `${base}/controls`, label: t('controls'), active: isControls, Icon: ShieldCheck, testId: 'settings-nav-controls' },
    { key: 'modules', href: `${base}/modules`, label: t('modules'), active: isModules, Icon: SlidersHorizontal, testId: 'settings-nav-modules' },
    { key: 'profile', href: `${base}/profile`, label: t('profile'), active: isProfile, Icon: Building2, testId: 'settings-nav-profile' },
    { key: 'audit', href: `${base}/audit`, label: t('audit'), active: isAudit, Icon: History, testId: 'settings-nav-audit' },
  ] as const;

  const links = allLinks.filter((link) => visible?.[link.key] !== false);
  const gridClass =
    links.length <= 2
      ? 'grid-cols-2'
      : links.length <= 4
        ? 'grid-cols-2 sm:grid-cols-4'
        : 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-7';

  return (
    <nav aria-label={t('label')} className={cn('grid gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1', gridClass)}>
      {links.map(({ href, label, active, Icon, testId }) => (
        <Link
          key={href}
          href={href}
          aria-current={active ? 'page' : undefined}
          data-testid={testId}
          className={cn(
            'flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition-colors sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
            active ? 'bg-white font-semibold text-brand shadow-xs' : 'text-slate-600 hover:text-slate-900',
          )}
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{label}</span>
        </Link>
      ))}
    </nav>
  );
}
