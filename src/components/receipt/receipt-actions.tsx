'use client';

import { Download, Loader2, MessageCircle, Printer, RefreshCw, Share2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { WhatsAppShareSheet } from '@/components/share/whatsapp-share-sheet';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import { formatPaperSlipDisplay } from '@/lib/receipt-book-page';
import { buildWhatsappLink } from '@/lib/whatsapp';
import { rotateReceiptShareTokenAction } from '@/server/ledger/actions';
import type { PublicReceiptDto } from '@/server/ledger/receipts';
import { recordShareAuditAction } from '@/server/share/actions';

export interface ReceiptActionsProps {
  receipt: PublicReceiptDto;
  locale: 'bn' | 'en';
  shareUrl: string;
  slipNumber?: string | null;
  receiptBookNumber?: string | null;
  attachmentSrc?: string;
  tenantSlug?: string;
  receiptId?: string;
  donorMobile?: string | null;
  canRotateLink?: boolean;
}

/**
 * Client-only action bar for receipts: WhatsApp deep link (`wa.me`), advanced WhatsApp share sheet
 * (templates, Web Share API file sharing + fallback, multi-recipient checklist), lazy `pdfmake` download, 80mm Print,
 * and admin-only public share-link rotation (CR08).
 */
export function ReceiptActions({
  receipt,
  locale,
  shareUrl,
  slipNumber,
  receiptBookNumber,
  attachmentSrc,
  tenantSlug,
  receiptId,
  donorMobile,
  canRotateLink,
}: ReceiptActionsProps) {
  const router = useRouter();
  const t = useTranslations('receipt');
  const [downloading, setDownloading] = useState(false);
  const [pdfErr, setPdfErr] = useState<string | null>(null);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotateStatus, setRotateStatus] = useState<string | null>(null);
  const [rotateErr, setRotateErr] = useState<string | null>(null);

  const instLabel = displayName({ name: receipt.institutionName, nameBn: receipt.institutionNameBn }, locale);
  const goodsLabel = receipt.goods
    ? `${receipt.goods.description} (${formatQuantity(receipt.goods.quantityMilli, locale)} ${displayName(
        { name: receipt.goods.unitName, nameBn: receipt.goods.unitNameBn },
        locale,
      )})`
    : null;
  const amountLabel =
    receipt.goods && !receipt.goods.isValued
      ? goodsLabel!
      : goodsLabel
        ? `${formatTaka(receipt.amount, locale)} · ${goodsLabel}`
        : formatTaka(receipt.amount, locale);
  const shareText = t('whatsappGreeting', {
    institution: instLabel,
    receiptNo: receipt.receiptNo,
    amount: amountLabel,
    url: shareUrl,
  });
  const waBuilt = buildWhatsappLink({ phone: donorMobile, text: shareText });

  const pdfLabels = useMemo(
    () => ({
      receiptTitle: t('pdfTitle'),
      voidWatermark: t('voidWatermark'),
      receiptNoLabel: t('labels.receiptNo'),
      dateLabel: t('labels.date'),
      fundLabel: t('labels.fund'),
      headLabel: t('labels.head'),
      methodLabel: t('labels.method'),
      payerLabel: t('labels.payer'),
      donorIdLabel: t('labels.donorId'),
      amountLabel: receipt.goods?.isValued ? t('labels.estimatedValue') : t('labels.amount'),
      inWordsLabel: t('labels.inWords'),
      collectorLabel: t('labels.collector'),
      verifyScanLabel: t('labels.verifyScan'),
      goodsItemLabel: t('labels.goodsItem'),
      goodsQuantityLabel: t('labels.goodsQuantity'),
      unvaluedMemoLabel: t('labels.unvaluedMemo'),
      purposeLabel: t('labels.purpose'),
      partyLabel: t('labels.party'),
      loanReceiveLabel: t('labels.loanReceive'),
      loanCollectLabel: t('labels.loanCollect'),
    }),
    [t, receipt.goods?.isValued],
  );

  async function handlePreparePdfFile(): Promise<{ file: File; blob: Blob }> {
    const { generateReceiptPdfBlob } = await import('@/lib/pdf/receipt-pdf');
    const blob = await generateReceiptPdfBlob(receipt, locale, shareUrl, pdfLabels);
    const file = new File([blob], `${receipt.receiptNo}.pdf`, { type: 'application/pdf' });
    return { file, blob };
  }

  const slipDisplay = formatPaperSlipDisplay(slipNumber, receiptBookNumber, locale);

  async function handleDownloadPdf() {
    if (downloading) return;
    setPdfErr(null);
    setDownloading(true);
    try {
      const { downloadReceiptPdf } = await import('@/lib/pdf/receipt-pdf');
      const { attachmentMissing } = await downloadReceiptPdf(receipt, locale, shareUrl, {
        ...pdfLabels,
        receiptTitle: slipDisplay ? `${t('title')} / ${slipDisplay}` : pdfLabels.receiptTitle,
      }, attachmentSrc);
      if (attachmentMissing) setPdfErr(t('pdfAttachmentMissing'));
    } catch {
      setPdfErr(t('pdfError'));
    } finally {
      setDownloading(false);
    }
  }

  function handleDirectWhatsappTap() {
    if (!tenantSlug) return;
    void recordShareAuditAction(tenantSlug, {
      channel: 'whatsapp_link',
      receiptId,
      recipientCount: 1,
      templateKey: 'receipt',
      hasFile: false,
    }).catch(() => {
      // Non-blocking audit telemetry
    });
  }

  async function handleRotateLink() {
    if (!tenantSlug || !receiptId || rotating) return;
    setRotating(true);
    setRotateErr(null);
    setRotateStatus(null);
    try {
      const res = await rotateReceiptShareTokenAction(tenantSlug, { receiptId });
      if (!res.ok) {
        setRotateErr(t('rotateLink.error'));
        return;
      }
      setConfirmRotate(false);
      setRotateStatus(t('rotateLink.success'));
      router.refresh();
    } catch {
      setRotateErr(t('rotateLink.error'));
    } finally {
      setRotating(false);
    }
  }

  return (
    <div className="no-print flex flex-col gap-3">
      {pdfErr && <ErrorState title={pdfErr} />}
      {rotateErr && <ErrorState title={rotateErr} />}
      {rotateStatus && (
        <p role="status" aria-live="polite" data-testid="receipt-rotate-status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-sm font-medium text-emerald-950">
          {rotateStatus}
        </p>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button asChild size="lg" className="w-full">
          <a
            href={waBuilt.href}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="receipt-wa-link"
            onClick={handleDirectWhatsappTap}
          >
            <MessageCircle aria-hidden="true" className="size-4" />
            <span>{t('actions.shareWhatsapp')}</span>
          </a>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="lg"
          data-testid="receipt-share-options-btn"
          onClick={() => setShareSheetOpen(true)}
          className="w-full"
        >
          <Share2 aria-hidden="true" className="size-4" />
          <span>{t('actions.moreShareOptions')}</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="lg"
          disabled={downloading}
          data-testid="receipt-pdf-btn"
          onClick={handleDownloadPdf}
          className="w-full"
        >
          {downloading ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Download aria-hidden="true" className="size-4" />}
          <span>{downloading ? t('actions.downloadingPdf') : t('actions.downloadPdf')}</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="lg"
          data-testid="receipt-print-btn"
          onClick={() => window.print()}
          className="w-full"
        >
          <Printer aria-hidden="true" className="size-4" />
          <span>{t('actions.print')}</span>
        </Button>
      </div>

      {canRotateLink && tenantSlug && receiptId && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          {!confirmRotate ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              data-testid="receipt-rotate-link-btn"
              onClick={() => setConfirmRotate(true)}
              className="w-full"
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              <span>{t('rotateLink.button')}</span>
            </Button>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-slate-700">{t('rotateLink.confirmHint')}</p>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={rotating}
                  onClick={() => setConfirmRotate(false)}
                >
                  {t('rotateLink.cancel')}
                </Button>
                <Button
                  type="button"
                  size="lg"
                  disabled={rotating}
                  data-testid="receipt-rotate-link-confirm-btn"
                  onClick={() => void handleRotateLink()}
                >
                  {rotating ? t('rotateLink.rotating') : t('rotateLink.confirm')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {shareSheetOpen && (
        <WhatsAppShareSheet
          open={shareSheetOpen}
          onClose={() => setShareSheetOpen(false)}
          locale={locale}
          defaultPhone={donorMobile}
          tenantSlug={tenantSlug}
          receiptId={receiptId}
          onPreparePdfFile={handlePreparePdfFile}
          templateVars={{
            institution: instLabel,
            receiptNo: receipt.receiptNo,
            amount: amountLabel,
            donor: receipt.donorName ?? receipt.payerName ?? '',
            url: shareUrl,
          }}
        />
      )}
    </div>
  );
}
