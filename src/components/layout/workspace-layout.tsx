import { getMessages, getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { LocalizedImpersonationBanner } from '@/components/admin/localized-impersonation';
import { displayName } from '@/lib/display-name';
import { institutionLogoUrl } from '@/lib/institution-logo';
import { createTenantDb } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { currentAccess, resolveRequestCtx } from '@/server/auth/request-scope';
import { currentUser } from '@/server/auth/session';
import { listMyInstitutions } from '@/server/tenants/signup';
import { AppBar } from './app-bar';
import { NavLoadingProvider } from './nav-progress';

export async function WorkspaceLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const [{ locale }, user] = await Promise.all([params, currentUser()]);
  const lang = locale === 'en' ? 'en' : 'bn';
  if (!user) redirect(`/${lang}/login`);

  const access = await currentAccess();
  const viewUser = access?.access?.target ?? user;
  const scope = access?.access ? await resolveRequestCtx(user, access.access.slug) : null;
  const [available, t] = await Promise.all([
    access
      ? (scope ? createTenantDb(scope, getAuth()).institutionProfile().then((p) =>
        [{ ...scope.tenant, role: scope.role, hasLogo: !!p.logoKey }]) : [])
      : listMyInstitutions(getAuth().db, user.id),
    getTranslations(),
  ]);
  const institutions = available.map(({ slug, name, nameBn, role, hasLogo }) => ({
    slug,
    label: displayName({ name, nameBn }, lang),
    roleLabel: t(`tenant.roles.${role}`),
    logoSrc: hasLogo ? institutionLogoUrl(slug) : undefined,
  }));

  const messages = access ? await getMessages() : null;
  return (
    <NavLoadingProvider loadingLabel={t('ui.loading')}>
      {access && messages && <LocalizedImpersonationBanner locale={lang}
        messages={{ adminAccess: messages.adminAccess! }} target={access.access?.target.name} mode={access.access?.access.mode} />}
      <AppBar institutions={institutions} userName={viewUser.name} locale={lang} labels={{
        menu: t('shell.menu'),
        appName: t('common.appName'),
        language: t(`common.language.${lang === 'bn' ? 'en' : 'bn'}`),
        institutions: t('shell.institutions'),
        noInstitutions: t('me.noInstitutions'),
        createInstitution: t('me.createInstitution'),
        profile: t('shell.profile'),
        logout: t('me.logout'),
      }} />
      {children}
    </NavLoadingProvider>
  );
}
