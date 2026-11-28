import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PledgesView } from '@/components/pledges/pledges-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { listPledgesData } from '@/server/ledger/pledge';

export default async function TenantPledgesPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; slug: string }>;
  searchParams: Promise<{ year?: string }>;
}) {
  const { locale, slug } = await params;
  const sp = await searchParams;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'donor.manage')) {
    notFound();
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const parsedYear = sp.year ? Number(sp.year) : undefined;
  const validYear =
    parsedYear !== undefined && Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
      ? parsedYear
      : undefined;

  const t = await getTranslations('pledges');
  const { db, client } = getAuth();
  const data = await listPledgesData(ctx, { db, client }, { year: validYear, locale: lang });

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="pledges-page-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <PledgesView slug={ctx.tenant.slug} locale={lang} writable={ctx.writable} data={data} />
    </main>
  );
}
