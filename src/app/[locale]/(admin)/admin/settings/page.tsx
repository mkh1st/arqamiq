import { getTranslations } from 'next-intl/server';
import { PlatformSettingsForm } from '@/components/admin/platform-settings-form';
import { requireSuperAdminPage } from '@/server/admin/auth';
import { loadAdminPlatformSettings } from '@/server/admin/tenants';

export default async function AdminPlatformSettingsPage() {
  await requireSuperAdminPage();
  const [settings, t] = await Promise.all([
    loadAdminPlatformSettings(),
    getTranslations('adminConsole.platformSettings'),
  ]);

  return (
    <>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-slate-700">{t('subtitle')}</p>
      </header>
      <PlatformSettingsForm initialSettings={settings} />
    </>
  );
}
