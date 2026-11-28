import { getTranslations } from 'next-intl/server';
import { StartAccessForm } from '@/components/admin/impersonation';
import { requireSuperAdminPage } from '@/server/admin/auth';
import { getAuth } from '@/server/auth/auth';
import { accessTargets } from '@/server/auth/impersonation-store';

export default async function AccessPage() {
  await requireSuperAdminPage();
  const [t, targets] = await Promise.all([getTranslations('adminAccess'), accessTargets(getAuth().db)]);
  return (
    <>
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <StartAccessForm targets={targets} />
    </>
  );
}
