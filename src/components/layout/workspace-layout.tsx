import { getMessages, getTranslations } from 'next-intl/server';
import { LocalizedImpersonationBanner } from '@/components/admin/localized-impersonation';
import { displayName } from '@/lib/display-name';
import { getAuth } from '@/server/auth/auth';
import { currentAccess, resolveRequestCtx } from '@/server/auth/request-scope';
import { currentUser } from '@/server/auth/session';
import { listMyInstitutions } from '@/server/tenants/signup';
import { AppBar } from './app-bar';

export async function WorkspaceLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const [{ locale }, user, access] = await Promise.all([params, currentUser(), currentAccess()]);
  if (!user) return children;
  const lang = locale === 'en' ? 'en' : 'bn';
  const viewUser = access?.access?.target ?? user;
  const scope = access?.access ? await resolveRequestCtx(user, access.access.slug) : null;
  const [available, t] = await Promise.all([
    access ? (scope ? [{ ...scope.tenant, role: scope.role }] : []) : listMyInstitutions(getAuth().db, user.id),
    getTranslations(),
  ]);
  const institutions = available.map(({ slug, name, nameBn, role }) => ({
    slug,
    label: displayName({ name, nameBn }, lang),
    roleLabel: t(`tenant.roles.${role}`),
  }));

  const messages = access ? await getMessages() : null;
  return (
    <>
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
    </>
  );
}
