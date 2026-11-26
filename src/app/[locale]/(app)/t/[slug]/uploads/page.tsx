import { getTranslations } from 'next-intl/server';
import { tables } from '@/db/repo';
import { TenantUploadsPanel } from '@/components/upload/tenant-uploads-panel';
import { getCtx, tenantDb } from '@/server/auth/ctx';

export default async function TenantUploadsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCtx(slug);
  const t = await getTranslations('uploads');
  const rows = (await tenantDb(ctx).select(tables.attachments))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 20)
    .map((a) => ({
      id: a.id,
      r2Key: a.r2Key,
      mime: a.mime,
      sizeBytes: a.sizeBytes,
      width: a.width,
      height: a.height,
    }));

  const canUpload = ctx.writable && ctx.role === 'inst_admin';

  return (
    <main className="mx-auto flex max-w-md flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
        <p className="text-sm text-slate-600">{t('intro')}</p>
      </header>
      <TenantUploadsPanel slug={ctx.tenant.slug} tenantId={ctx.tenant.id} canUpload={canUpload} initialAttachments={rows} />
    </main>
  );
}
