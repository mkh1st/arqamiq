import { AppBar } from '@/components/layout/app-bar';
import { displayName } from '@/lib/display-name';
import { getAuth } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { listMyInstitutions } from '@/server/tenants/signup';

// The app shell: a top bar on every signed-in page (which institution you are in, switch, language, sign out).
// Pages still do their own sign-in check; this only decides whether to draw the bar.
export default async function AppLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const user = await currentUser();
  if (!user) return children;
  const lang = locale === 'en' ? 'en' : 'bn';
  const institutions = (await listMyInstitutions(getAuth().db, user.id)).map((i) => ({
    slug: i.slug,
    label: displayName({ name: i.name, nameBn: i.nameBn }, lang),
    role: i.role,
  }));
  return (
    <>
      <AppBar institutions={institutions} userName={user.name} />
      {children}
    </>
  );
}
