import { getLocale, getTranslations } from 'next-intl/server';
import { displayName } from '@/lib/display-name';
import { requireSuperAdminPage } from '@/server/admin/auth';
import { loadAdminHealth } from '@/server/admin/tenants';

export default async function AdminHealthPage() {
  await requireSuperAdminPage();
  const [alerts, t, locale] = await Promise.all([loadAdminHealth(), getTranslations('adminConsole'), getLocale()]);
  const formatDate = new Intl.DateTimeFormat(locale === 'bn' ? 'bn-BD' : 'en-BD', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka',
  });
  return (
    <>
      <h1 className="text-2xl font-semibold">{t('health')}</h1>
      <p className="text-slate-700">{t('openAlerts')}</p>
      {alerts.length === 0 && <p>{t('emptyAlerts')}</p>}
      <ul className="space-y-3">
        {alerts.map((alert) => (
          <li key={alert.id} className="rounded-xl border p-4">
            <h2 className="font-semibold">{t(`checks.${alert.check}`)}</h2>
            <p>{alert.tenantName ? displayName({ name: alert.tenantName, nameBn: alert.tenantNameBn }, locale === 'bn' ? 'bn' : 'en') : t('platform')}</p>
            <time dateTime={alert.createdAt.toISOString()} className="text-sm text-slate-700">{formatDate.format(alert.createdAt)}</time>
            <details className="mt-2">
              <summary className="min-h-12 cursor-pointer py-3 font-medium">{t('details')}</summary>
              <pre className="whitespace-pre-wrap break-all rounded-lg bg-slate-50 p-3 text-sm">{JSON.stringify(alert.details, null, 2)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
