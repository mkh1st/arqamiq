import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoanDetailView } from '@/components/loans/loan-detail-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { getLoanDetail } from '@/server/ledger/loan';

export default async function TenantLoanDetailPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string; id: string }>;
}) {
  const { locale, slug, id } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'entry.expense')) {
    notFound();
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('loans');
  const { db, client } = getAuth();
  const detail = await getLoanDetail(ctx, { db, client }, id);
  if (!detail) {
    notFound();
  }

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="loan-detail-title" className="text-xl font-semibold text-slate-900">
          {t('detail.title')}
        </h1>
      </header>

      <LoanDetailView slug={ctx.tenant.slug} locale={lang} detail={detail} />
    </main>
  );
}
