import { getTranslations } from 'next-intl/server';
import { GoodsView } from '@/components/goods/goods-view';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { listGoodsPageData } from '@/server/ledger/goods';

export default async function TenantGoodsPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('goods');
  const { db, client } = getAuth();
  const data = await listGoodsPageData(ctx, { db, client });

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="goods-page-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </header>

      <GoodsView slug={ctx.tenant.slug} locale={lang} initialData={data} />
    </main>
  );
}
