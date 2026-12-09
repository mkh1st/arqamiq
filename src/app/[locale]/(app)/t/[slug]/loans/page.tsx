import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoansView } from '@/components/loans/loans-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { listLoansWorkspace } from '@/server/ledger/loan';

export default async function TenantLoansPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'entry.expense')) {
    notFound();
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('loans');
  const { db, client } = getAuth();
  const data = await listLoansWorkspace(ctx, { db, client });

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="loans-page-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <LoansView
        slug={ctx.tenant.slug}
        locale={lang}
        canManageParties={can(ctx, 'fund.manage')}
        data={data}
      />
    </main>
  );
}
