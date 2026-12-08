import { ArrowLeft } from 'lucide-react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ReceiptView } from '@/components/receipt/receipt-view';
import { ErrorState } from '@/components/ui/states';
import { Link } from '@/i18n/navigation';
import { attachmentUrl } from '@/lib/attachment-url';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { AuthzError, can } from '@/server/auth/rbac';
import { LedgerError } from '@/server/ledger/errors';
import { getTenantReceiptById } from '@/server/ledger/receipts';

async function resolveOrigin(): Promise<string> {
  const hdrs = await headers();
  const host = hdrs.get('x-forwarded-host') ?? hdrs.get('host');
  if (!host) return '';
  const proto = hdrs.get('x-forwarded-proto') ?? (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export default async function StaffReceiptPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string; id: string }>;
}) {
  const { locale, slug, id } = await params;
  const ctx = await getCtx(slug);
  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('receipt');
  const tErr = await getTranslations('errors.ledger');
  const { db, client } = getAuth();

  let receipt = null;
  let forbidden = false;
  try {
    receipt = await getTenantReceiptById(ctx, { db, client }, id);
  } catch (err) {
    if ((err instanceof LedgerError || err instanceof AuthzError) && err.code === 'FORBIDDEN') {
      forbidden = true;
    } else {
      throw err;
    }
  }

  if (forbidden) {
    return (
      <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4 sm:p-6">
        <ErrorState title={tErr('FORBIDDEN')} />
        <Link href={`/t/${ctx.tenant.slug}`} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand underline underline-offset-4">
          <ArrowLeft aria-hidden="true" className="size-4" />
          <span>{t('actions.backToWorkspace')}</span>
        </Link>
      </main>
    );
  }

  if (!receipt) notFound();

  const origin = await resolveOrigin();
  const shareUrl = `${origin}/${lang}/receipt/${receipt.shareToken}`;
  const canRotateLink = can(ctx, 'receipt.rotate_link') && ctx.writable;

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4 sm:p-6">
      <div className="no-print">
        <Link href={`/t/${ctx.tenant.slug}`} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-slate-700 hover:text-slate-900">
          <ArrowLeft aria-hidden="true" className="size-4" />
          <span>{t('actions.backToWorkspace')}</span>
        </Link>
      </div>
      <ReceiptView
        receipt={receipt}
        locale={lang}
        shareUrl={shareUrl}
        staffMemo={receipt.memo}
        slipNumber={receipt.slipNumber}
        receiptBookNumber={receipt.receiptBookNumber}
        attachmentSrc={receipt.imageAttachmentId ? attachmentUrl(ctx.tenant.slug, receipt.imageAttachmentId) : undefined}
        otherAttachmentSources={receipt.otherAttachmentIds.map((id) => attachmentUrl(ctx.tenant.slug, id))}
        tenantSlug={ctx.tenant.slug}
        receiptId={receipt.receiptId}
        donorMobile={receipt.donorMobile}
        canRotateLink={canRotateLink}
      />
    </main>
  );
}
