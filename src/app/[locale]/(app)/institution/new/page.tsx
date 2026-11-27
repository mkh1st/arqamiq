import { getTranslations } from 'next-intl/server';
import { InstitutionForm } from '@/components/institution/institution-form';
import { Link, redirect } from '@/i18n/navigation';
import { currentUser } from '@/server/auth/session';

export default async function NewInstitutionPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale });
  if (user!.mustChangePassword) redirect({ href: '/change-password', locale });
  const t = await getTranslations('institution');
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-slate-600">{t('intro')}</p>
      <InstitutionForm defaultMobile={user!.mobile ? `0${user!.mobile.slice(4)}` : ''} />
      <Link href="/me" data-testid="to-profile" className="inline-flex min-h-11 items-center text-sm font-medium text-slate-700 underline underline-offset-4">{t('backToProfile')}</Link>
    </main>
  );
}
