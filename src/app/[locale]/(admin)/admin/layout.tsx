import { NextIntlClientProvider } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireSuperAdminPage } from '@/server/admin/auth';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireSuperAdminPage();
  const [t, access, feedback] = await Promise.all([
    getTranslations('adminConsole'), getTranslations('adminAccess'), getTranslations('feedback'),
  ]);
  const linkClass = 'inline-flex min-h-12 items-center rounded-lg px-3 font-medium text-emerald-950 hover:bg-emerald-100';
  return (
    <NextIntlClientProvider>
      <>
        <header className="border-b bg-emerald-50">
          <div className="mx-auto max-w-5xl px-4 py-2">
            <p className="font-semibold text-emerald-950">{t('title')}</p>
            <nav aria-label={t('title')} className="flex flex-wrap gap-1">
              <Link href="/admin" prefetch={false} className={linkClass}>{t('tenants')}</Link>
              <Link href="/admin/health" prefetch={false} className={linkClass}>{t('health')}</Link>
              <Link href="/admin/feedback" prefetch={false} className={linkClass}>{feedback('title')}</Link>
              <Link href="/admin/access" className={linkClass}>{access('title')}</Link>
              <Link href="/admin/settings" prefetch={false} className={linkClass}>{t('settings')}</Link>
              <Link href="/me" className={linkClass}>{t('account')}</Link>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-5xl space-y-5 px-4 py-6">{children}</main>
      </>
    </NextIntlClientProvider>
  );
}
