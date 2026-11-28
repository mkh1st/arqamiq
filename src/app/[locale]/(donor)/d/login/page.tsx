import { getTranslations } from 'next-intl/server';
import { DonorLoginForm } from '@/components/donors/donor-login-form';
import { redirect } from '@/i18n/navigation';
import { getCurrentDonorSession } from '@/server/donors/portal-session';

export default async function DonorLoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ org?: string }>;
}) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  const session = await getCurrentDonorSession();
  if (session) {
    redirect({ href: '/d', locale });
  }

  const rawOrg = typeof query.org === 'string' ? query.org.trim().toLowerCase() : '';
  const initialSlug = /^[a-z0-9-]+$/.test(rawOrg) ? rawOrg : '';
  const t = await getTranslations('donorPortal.login');

  return (
    <main className="mx-auto flex w-full max-w-md flex-col justify-center gap-6 px-4 py-8 sm:px-6 sm:py-12">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="mb-5">
          <h1 className="text-2xl font-bold text-slate-900" data-testid="donor-login-title">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-slate-600">{t('subtitle')}</p>
        </div>
        <DonorLoginForm initialSlug={initialSlug} />
      </div>
    </main>
  );
}
