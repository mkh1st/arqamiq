import { getTranslations } from 'next-intl/server';
import { AuthForm } from '@/components/auth/auth-form';
import { GoogleOAuthButton } from '@/components/auth/google-oauth-button';
import { Link, redirect } from '@/i18n/navigation';
import { mapOAuthErrorCode } from '@/lib/oauth-error';
import { getAuth, isGoogleOAuthConfigured } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { landingFor } from '@/server/tenants/signup';

export default async function SignupPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { locale } = await params;
  const user = await currentUser();
  if (user) {
    if (user.mustChangePassword) redirect({ href: '/change-password', locale });
    redirect({ href: await landingFor(getAuth().db, user.id), locale });
  }
  const sp = await searchParams;
  const oauthError = mapOAuthErrorCode(sp.error);
  const googleEnabled = isGoogleOAuthConfigured();
  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('auth');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">{t('signup.title')}</h1>
      {oauthError && (
        <div role="alert" data-testid="oauth-alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
          {t(`oauthErrors.${oauthError}`)}
        </div>
      )}
      <AuthForm mode="signup" />
      {googleEnabled && <GoogleOAuthButton mode="signup" locale={lang} />}
      <p className="text-center text-sm text-slate-600">
        {t('signup.haveAccount')}{' '}
        <Link href="/login" className="inline-flex min-h-11 items-center font-medium text-slate-900 underline underline-offset-4">{t('signup.loginLink')}</Link>
      </p>
    </main>
  );
}
