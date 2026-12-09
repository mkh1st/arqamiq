'use client';

import { Building2, History, KeyRound, Layers, ShieldCheck, SlidersHorizontal, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/utils';

export function SettingsNav({ slug }: { slug: string }) {
  const t = useTranslations('settings.nav');
  const pathname = usePathname();
  const base = `/t/${slug}/settings`;
  const isProfile = pathname === `${base}/profile`;
  const isAudit = pathname === `${base}/audit`;
  const isUsers = pathname === `${base}/users` || pathname.startsWith(`${base}/users/`);
  const isPermissions = pathname === `${base}/permissions` || pathname.startsWith(`${base}/permissions/`);
  const isControls = pathname === `${base}/controls` || pathname.startsWith(`${base}/controls/`);
  const isModules = pathname === `${base}/modules` || pathname.startsWith(`${base}/modules/`);

  const links = [
    { href: base, label: t('masterData'), active: !isUsers && !isPermissions && !isControls && !isModules && !isProfile && !isAudit, Icon: Layers, testId: 'settings-nav-master' },
    { href: `${base}/users`, label: t('users'), active: isUsers, Icon: Users, testId: 'settings-nav-users' },
    { href: `${base}/permissions`, label: t('permissions'), active: isPermissions, Icon: KeyRound, testId: 'settings-nav-permissions' },
    { href: `${base}/controls`, label: t('controls'), active: isControls, Icon: ShieldCheck, testId: 'settings-nav-controls' },
    { href: `${base}/modules`, label: t('modules'), active: isModules, Icon: SlidersHorizontal, testId: 'settings-nav-modules' },
    { href: `${base}/profile`, label: t('profile'), active: isProfile, Icon: Building2, testId: 'settings-nav-profile' },
    { href: `${base}/audit`, label: t('audit'), active: isAudit, Icon: History, testId: 'settings-nav-audit' },
  ] as const;

  return (
    <nav aria-label={t('label')} className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1">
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
