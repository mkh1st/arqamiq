import { ImpersonationBanner } from '@/components/admin/impersonation';
import { currentAccess, resolveRequestCtx } from '@/server/auth/request-scope';
import { AppShell } from '@/components/layout/app-shell';
import { displayName } from '@/lib/display-name';
import { getAuth } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { listMyInstitutions } from '@/server/tenants/signup';

// The app shell: AppBar on every signed-in page + responsive BottomNav/sidebar inside a tenant workspace.
// Pages still do their own sign-in check; this only decides whether to draw the shell.
export default async function AppLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const [user, access] = await Promise.all([currentUser(), currentAccess()]);
  if (!user) return children;
  const lang = locale === 'en' ? 'en' : 'bn';
  const viewUser = access?.access?.target ?? user;
  const scope = access?.access ? await resolveRequestCtx(user, access.access.slug) : null;
  const available = access ? (scope ? [{ ...scope.tenant, role: scope.role }] : []) : await listMyInstitutions(getAuth().db, user.id);
  const institutions = available.map((i) => ({
    slug: i.slug,
    label: displayName({ name: i.name, nameBn: i.nameBn }, lang),
    role: i.role,
    modules: i.modules,
  }));
  return (
    <>
      {access && <ImpersonationBanner target={access.access?.target.name} mode={access.access?.access.mode} />}
      <AppShell institutions={institutions} userName={viewUser.name}>
        {children}
      </AppShell>
    </>
  );
}
