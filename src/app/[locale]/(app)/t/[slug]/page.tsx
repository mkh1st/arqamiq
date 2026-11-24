import { getTranslations } from 'next-intl/server';
import { tables } from '@/db/repo';
import { Link } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { getCtx, tenantDb } from '@/server/auth/ctx';

// Minimal tenant home: proves the request context and the tenant-scoped repo end to end.
// The real dashboard (fund balances) arrives in P9.
export default async function TenantHome({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug); // sign-in redirect, or 404 for anyone who is not an active member
  const funds = (await tenantDb(ctx).select(tables.funds)).sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  const t = await getTranslations('tenant');
  const lang = locale === 'en' ? 'en' : 'bn';

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md flex-col justify-center gap-6 p-6">
      <h1 data-testid="tenant-name" className="text-2xl font-semibold">{displayName({ name: ctx.tenant.name, nameBn: ctx.tenant.nameBn }, lang)}</h1>
      {!ctx.writable && (
        <div role="status" data-testid="tenant-suspended" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {t('suspended')}
        </div>
      )}
      <p>
        <span className="text-slate-500">{t('role')}: </span>
        <span data-testid="tenant-role" className="font-medium">{t(`roles.${ctx.role}`)}</span>
      </p>
      <section>
        <h2 className="mb-2 text-lg font-medium">{t('funds')}</h2>
        {funds.length === 0 ? (
          <p className="text-slate-500">{t('noFunds')}</p>
        ) : (
          <ul data-testid="fund-list" className="flex flex-col gap-2">
            {funds.map((f) => (
              <li key={f.id} className="rounded-lg border border-slate-200 p-3">
                {displayName({ name: f.name, nameBn: f.nameBn }, lang)}
              </li>
            ))}
          </ul>
        )}
      </section>
      <Link href="/me" data-testid="to-profile" className="inline-flex min-h-11 items-center text-sm font-medium text-slate-700 underline underline-offset-4">{t('allInstitutions')}</Link>
    </main>
  );
}
