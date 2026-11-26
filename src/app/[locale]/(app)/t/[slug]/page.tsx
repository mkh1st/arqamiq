import { Paperclip } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { tables } from '@/db/repo';
import { Link } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { getCtx, tenantDb } from '@/server/auth/ctx';

// Minimal tenant home: proves request context, tenant-scoped repo, and shared UI primitives end to end.
// Full live balances arrive in P9-S01.
export default async function TenantHome({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug); // sign-in redirect, or 404 for anyone who is not an active member
  const funds = (await tenantDb(ctx).select(tables.funds)).sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  const t = await getTranslations();
  const lang = locale === 'en' ? 'en' : 'bn';

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md flex-col justify-center gap-6 p-6">
      <div className="flex flex-col gap-2">
        <h1 data-testid="tenant-name" className="text-2xl font-semibold text-slate-900">
          {displayName({ name: ctx.tenant.name, nameBn: ctx.tenant.nameBn }, lang)}
        </h1>
        <p className="text-sm text-slate-600">
          <span>{t('tenant.role')}: </span>
          <span data-testid="tenant-role" className="font-semibold text-brand">
            {t(`tenant.roles.${ctx.role}`)}
          </span>
        </p>
      </div>
      {!ctx.writable && (
        <div role="status" data-testid="tenant-suspended" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {t('tenant.suspended')}
        </div>
      )}
      <section>
        <h2 className="mb-2 text-lg font-medium text-slate-900">{t('tenant.funds')}</h2>
        {funds.length === 0 ? (
          <EmptyState title={t('tenant.noFunds')} />
        ) : (
          <ul data-testid="fund-list" className="flex flex-col gap-2">
            {funds.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
                <span className="min-w-0 truncate font-medium text-slate-900">{displayName({ name: f.name, nameBn: f.nameBn }, lang)}</span>
                <Money value={0} locale={lang} kind="neutral" kindLabel={t('ui.moneyKind.neutral')} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="flex flex-col gap-3">
        <Button asChild size="lg" className="w-full">
          <Link href={`/t/${ctx.tenant.slug}/uploads`} data-testid="tenant-uploads-link">
            <Paperclip aria-hidden="true" className="size-4" />
            <span>{t('shell.uploads')}</span>
          </Link>
        </Button>
        <Link href="/me" data-testid="to-profile" className="inline-flex min-h-11 items-center text-sm font-medium text-slate-700 underline underline-offset-4">
          {t('tenant.allInstitutions')}
        </Link>
      </div>
    </main>
  );
}
