import { AppShell } from '@/components/layout/app-shell';
import { displayName } from '@/lib/display-name';
import { getAuth } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { listMyInstitutions } from '@/server/tenants/signup';

// The app shell: AppBar on every signed-in page + responsive BottomNav/sidebar inside a tenant workspace.
// Pages still do their own sign-in check; this only decides whether to draw the shell.
export default async function AppLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const user = await currentUser();
  if (!user) return children;
  const lang = locale === 'en' ? 'en' : 'bn';
  const institutions = (await listMyInstitutions(getAuth().db, user.id)).map((i) => ({
    slug: i.slug,
    label: displayName({ name: i.name, nameBn: i.nameBn }, lang),
    role: i.role,
    modules: i.modules,
  }));
  return (
    <AppShell institutions={institutions} userName={user.name}>
      {children}
    </AppShell>
  );
}
