import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ReconcileView } from '@/components/payments/reconcile-view';
import { DonorTransferReview } from '@/components/payments/donor-transfers';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { getPaymentsWorkspace } from '@/server/payments/reconcile';
import { listPendingDonorPaymentReports } from '@/server/payments/donor-reports';

export default async function TenantPaymentsPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'report.own')) {
    notFound();
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('reconcilePayments');
  const { db, client } = getAuth();
  const [data, donorReports] = await Promise.all([
    getPaymentsWorkspace(ctx, { db, client }, lang),
    listPendingDonorPaymentReports(ctx, { db, client }),
  ]);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="payments-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <DonorTransferReview reports={donorReports} workspace={{ ...data, canReconcile: data.canReconcile && data.writable }} />
      <ReconcileView initialData={data} />
    </main>
  );
}
