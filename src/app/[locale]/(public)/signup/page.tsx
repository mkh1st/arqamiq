import { getTranslations } from 'next-intl/server';
import { AuthForm } from '@/components/auth/auth-form';
import { Link, redirect } from '@/i18n/navigation';
import { currentUser } from '@/server/auth/session';

export default async function SignupPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (await currentUser()) redirect({ href: '/me', locale });
  const t = await getTranslations('auth');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">{t('signup.title')}</h1>
      <AuthForm mode="signup" />
      <p className="text-center text-sm text-slate-600">
        {t('signup.haveAccount')}{' '}
        <Link href="/login" className="inline-flex min-h-11 items-center font-medium text-slate-900 underline underline-offset-4">{t('signup.loginLink')}</Link>
      </p>
    </main>
  );
}
