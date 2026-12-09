import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PermissionsView } from '@/components/settings/permissions-view';
import { SettingsNav } from '@/components/settings/settings-nav';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { settingsNavVisibility } from '@/server/settings/nav-visibility';
import { getRolePermissionsData } from '@/server/settings/permissions';

export default async function TenantPermissionsSettingsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'user.manage')) {
    notFound();
  }

  const t = await getTranslations('settings.permissions');
  const { db, client } = getAuth();
  const data = await getRolePermissionsData(ctx, { db, client });

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="permissions-settings-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <SettingsNav slug={ctx.tenant.slug} visible={settingsNavVisibility(ctx)} />
      <PermissionsView slug={ctx.tenant.slug} initialData={data} />
    </main>
  );
}
