import { getTranslations } from 'next-intl/server';
import { ChangePasswordForm } from '@/components/auth/change-password-form';
import { redirect } from '@/i18n/navigation';
import { currentUser } from '@/server/auth/session';

export default async function ChangePasswordPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale });

  const t = await getTranslations('changePassword');

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md flex-col justify-center gap-5 p-6">
      <div className="flex flex-col gap-1.5">
        <h1 data-testid="change-pw-title" className="text-2xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">
          {user!.mustChangePassword ? t('forcedIntro') : t('voluntaryIntro')}
        </p>
      </div>
      <ChangePasswordForm />
    </main>
  );
}
