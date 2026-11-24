import { getTranslations } from 'next-intl/server';
import { AuthForm } from '@/components/auth/auth-form';
import { Link, redirect } from '@/i18n/navigation';
import { currentUser } from '@/server/auth/session';

export default async function LoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (await currentUser()) redirect({ href: '/me', locale });
  const t = await getTranslations('auth');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">{t('login.title')}</h1>
      <AuthForm mode="login" />
      <p className="text-center text-sm text-slate-600">
        {t('login.noAccount')}{' '}
        <Link href="/signup" className="inline-flex min-h-11 items-center font-medium text-slate-900 underline underline-offset-4">{t('login.signupLink')}</Link>
      </p>
    </main>
  );
}
