'use client';

import { Layers, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/utils';

export function SettingsNav({ slug }: { slug: string }) {
  const t = useTranslations('settings.nav');
  const pathname = usePathname();
  const base = `/t/${slug}/settings`;
  const isUsers = pathname === `${base}/users` || pathname.startsWith(`${base}/users/`);

  const links = [
    { href: base, label: t('masterData'), active: !isUsers, Icon: Layers, testId: 'settings-nav-master' },
    { href: `${base}/users`, label: t('users'), active: isUsers, Icon: Users, testId: 'settings-nav-users' },
  ] as const;

  return (
    <nav aria-label={t('masterData')} className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-100 p-1">
      {links.map(({ href, label, active, Icon, testId }) => (
        <Link
          key={href}
          href={href}
          aria-current={active ? 'page' : undefined}
          data-testid={testId}
          className={cn(
            'flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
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
