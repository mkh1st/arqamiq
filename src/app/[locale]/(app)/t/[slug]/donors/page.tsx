import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DonorsView } from '@/components/donors/donors-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { listDonors } from '@/server/donors/service';

export default async function TenantDonorsPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'donor.quickadd')) {
    notFound();
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('donors');
  const { db, client } = getAuth();
  const res = await listDonors(ctx, { db, client }, { includeInactive: true, limit: 200 });
  const initialDonors = res.ok ? res.data : [];

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="donors-page-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <DonorsView
        slug={ctx.tenant.slug}
        locale={lang}
        writable={ctx.writable}
        canViewHistory={can(ctx, 'report.all')}
        canManage={can(ctx, 'donor.manage')}
        canResetPin={can(ctx, 'donor.pin.reset')}
        initialDonors={initialDonors}
      />
    </main>
  );
}
