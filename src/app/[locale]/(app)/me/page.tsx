import { getTranslations } from 'next-intl/server';
import { ConnectedAccounts } from '@/components/auth/connected-accounts';
import { InvitationsList } from '@/components/auth/invitations-list';
import { ChangeOwnPassword } from '@/components/auth/change-own-password';
import { EditProfile } from '@/components/auth/edit-profile';
import { BrandMark } from '@/components/layout/brand-mark';
import { Button } from '@/components/ui/button';
import { Link, redirect } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { mapOAuthErrorCode } from '@/lib/oauth-error';
import { getAuth, isGoogleOAuthConfigured } from '@/server/auth/auth';
import { signOutAction } from '@/server/auth/actions';
import { currentUser } from '@/server/auth/session';
import { currentAccess } from '@/server/auth/request-scope';
import { getAuthProviders } from '@/server/auth/service';
import { listPendingInvitations } from '@/server/auth/staff';
import { listMyInstitutions } from '@/server/tenants/signup';

// Minimal protected page: proves login end to end. The real workspace arrives with tenancy (P2-S02).
export default async function MePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ google?: string | string[]; error?: string | string[] }>;
}) {
  const { locale } = await params;
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale });
  if (user!.mustChangePassword) redirect({ href: '/change-password', locale });
  const sp = await searchParams;
  const linkedBanner = (Array.isArray(sp.google) ? sp.google[0] : sp.google) === 'linked';
  const oauthError = mapOAuthErrorCode(sp.error);
  const googleEnabled = isGoogleOAuthConfigured();
  const t = await getTranslations('me');
  const tt = await getTranslations('tenant');
  const lang = locale === 'en' ? 'en' : 'bn';
  const db = getAuth().db;
  const [institutions, invitations, access, providers] = await Promise.all([
    listMyInstitutions(db, user!.id),
    listPendingInvitations(db, user!.id),
    currentAccess(),
    getAuthProviders(db, user!.id),
  ]);
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md flex-col gap-5 p-5 sm:p-6">
      <section className="grid gap-4 rounded-3xl border border-brand/10 bg-linear-to-br from-brand-soft/70 to-white p-4 shadow-xs sm:p-5">
        <header className="flex items-center gap-3">
          <BrandMark testId="me-brand-mark" className="size-14 shrink-0 rounded-2xl" />
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
        </header>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
        <dt className="text-slate-500">{t('name')}</dt>
        <dd data-testid="me-name" className="break-words font-medium">{user!.name}</dd>
        {user!.mobile && (<><dt className="text-slate-500">{t('mobile')}</dt><dd data-testid="me-mobile" className="font-medium">{user!.mobile}</dd></>)}
        {user!.email && (<><dt className="text-slate-500">{t('email')}</dt><dd data-testid="me-email" className="font-medium break-all">{user!.email}</dd></>)}
      </dl>
        {!access && <EditProfile name={user!.name} />}
        {!access && providers.hasCredential && <ChangeOwnPassword />}
        {!access && googleEnabled && (
          <ConnectedAccounts
            locale={lang}
            hasGoogle={providers.hasGoogle}
            hasCredential={providers.hasCredential}
            allowGoogleLink={providers.allowGoogleLink}
            linkedBanner={linkedBanner}
            oauthError={oauthError}
          />
        )}
      </section>
      <InvitationsList locale={lang} initialInvitations={invitations} />
      <section>
        <h2 className="mb-2 text-lg font-medium">{t('institutions')}</h2>
        {institutions.length === 0 ? (
          <p data-testid="no-institutions" className="text-slate-500">{t('noInstitutions')}</p>
        ) : (
          <ul data-testid="institution-list" className="flex flex-col gap-2">
            {institutions.map((i) => (
              <li key={i.slug}>
                <Link href={`/t/${i.slug}`} className="flex min-h-12 flex-col justify-center rounded-lg border border-slate-200 p-3 active:bg-slate-50">
                  <span className="font-medium">{displayName({ name: i.name, nameBn: i.nameBn }, lang)}</span>
                  <span className="text-sm text-slate-500">{tt(`roles.${i.role}`)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href="/institution/new" data-testid="create-institution" className={`mt-3 inline-flex min-h-12 w-full items-center justify-center rounded-lg border border-slate-900 px-4 text-base font-medium ${institutions.length === 0 ? 'bg-slate-900 text-white active:bg-slate-800' : 'active:bg-slate-100'}`}>
          {t('createInstitution')}
        </Link>
      </section>
      <form action={signOutAction}>
        <Button type="submit" variant="outline" className="h-12 w-full text-base">{t('logout')}</Button>
      </form>
    </main>
  );
}
