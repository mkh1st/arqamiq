import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { SettingsNav } from '@/components/settings/settings-nav';
import { UsersView } from '@/components/settings/users-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { settingsNavVisibility } from '@/server/settings/nav-visibility';
import { getUsersSettingsData } from '@/server/settings/users';

export default async function TenantUsersSettingsPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'user.manage')) {
    notFound();
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('settings.users');
  const { db, client } = getAuth();
  const data = await getUsersSettingsData(ctx, { db, client });

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="users-settings-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <SettingsNav slug={ctx.tenant.slug} visible={settingsNavVisibility(ctx)} />
      <UsersView slug={ctx.tenant.slug} locale={lang} initialData={data} />
    </main>
  );
}
