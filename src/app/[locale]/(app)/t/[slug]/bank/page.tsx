import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { BankMoveView } from '@/components/bank/bank-move-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { AuthzError, can, requireCan } from '@/server/auth/rbac';
import { getBankMoveWorkspace } from '@/server/ledger/cashMove';

export default async function TenantBankMovePage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  try {
    requireCan(ctx, 'entry.expense');
  } catch (err) {
    if (err instanceof AuthzError) notFound();
    throw err;
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('bankMove');
  const { db, client } = getAuth();
  const data = await getBankMoveWorkspace(ctx, { db, client });

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="bank-move-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <BankMoveView
        slug={ctx.tenant.slug}
        locale={lang}
        canManageSettings={can(ctx, 'fund.manage')}
        initialData={data}
      />
    </main>
  );
}
