import { getLocale, getTranslations } from 'next-intl/server';
import { AdminRecoveryForm } from '@/components/admin/admin-recovery-form';
import { TenantStatusForm } from '@/components/admin/tenant-status-form';
import { displayName } from '@/lib/display-name';
import { requireSuperAdminPage } from '@/server/admin/auth';
import { listAdminTenantAdmins, listAdminTenants } from '@/server/admin/tenants';

export default async function AdminTenantsPage() {
  await requireSuperAdminPage();
  const [rows, admins, t, locale] = await Promise.all([
    listAdminTenants(),
    listAdminTenantAdmins(),
    getTranslations('adminConsole'),
    getLocale(),
  ]);
  const adminsByTenant = new Map<string, typeof admins>();
  for (const admin of admins) {
    const list = adminsByTenant.get(admin.tenantId) ?? [];
    list.push(admin);
    adminsByTenant.set(admin.tenantId, list);
  }
  return (
    <>
      <h1 className="text-2xl font-semibold">{t('tenants')}</h1>
      <p className="text-slate-700">{t('suspensionHelp')}</p>
      {rows.length === 0 && <p>{t('emptyTenants')}</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {rows.map((tenant) => (
          <li key={tenant.id} data-testid={`platform-tenant-${tenant.slug}`} className="flex flex-col items-start gap-3 rounded-xl border p-4">
            <div>
              <h2 className="break-words text-lg font-semibold">{displayName(tenant, locale === 'bn' ? 'bn' : 'en')}</h2>
              <p className="break-all text-sm text-slate-600">{tenant.slug}</p>
            </div>
            <p className={tenant.status === 'suspended' ? 'font-medium text-red-800' : 'font-medium text-emerald-900'}>
              {t(`status.${tenant.status}`)}
            </p>
            <TenantStatusForm id={tenant.id} status={tenant.status} />
            <AdminRecoveryForm tenantId={tenant.id} admins={adminsByTenant.get(tenant.id) ?? []} />
          </li>
        ))}
      </ul>
    </>
  );
}
