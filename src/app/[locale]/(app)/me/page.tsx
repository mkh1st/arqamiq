import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/button';
import { redirect } from '@/i18n/navigation';
import { signOutAction } from '@/server/auth/actions';
import { currentUser } from '@/server/auth/session';

// Minimal protected page: proves login end to end. The real workspace arrives with tenancy (P2-S02).
export default async function MePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale });
  const t = await getTranslations('me');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-slate-600">{t('signedInAs')}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <dt className="text-slate-500">{t('name')}</dt>
        <dd data-testid="me-name" className="font-medium">{user!.name}</dd>
        {user!.mobile && (<><dt className="text-slate-500">{t('mobile')}</dt><dd data-testid="me-mobile" className="font-medium">{user!.mobile}</dd></>)}
        {user!.email && (<><dt className="text-slate-500">{t('email')}</dt><dd data-testid="me-email" className="font-medium break-all">{user!.email}</dd></>)}
      </dl>
      <form action={signOutAction}>
        <Button type="submit" variant="outline" className="h-12 w-full text-base">{t('logout')}</Button>
      </form>
    </main>
  );
}
