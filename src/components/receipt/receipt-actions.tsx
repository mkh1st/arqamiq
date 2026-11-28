'use client';

import { Download, Loader2, MessageCircle, Printer, Share2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { WhatsAppShareSheet } from '@/components/share/whatsapp-share-sheet';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import { buildWhatsappLink } from '@/lib/whatsapp';
import type { PublicReceiptDto } from '@/server/ledger/receipts';
import { recordShareAuditAction } from '@/server/share/actions';

export interface ReceiptActionsProps {
  receipt: PublicReceiptDto;
  locale: 'bn' | 'en';
  shareUrl: string;
  tenantSlug?: string;
  receiptId?: string;
  donorMobile?: string | null;
}

/**
 * Client-only action bar for receipts: WhatsApp deep link (`wa.me`), advanced WhatsApp share sheet
 * (templates, Web Share API file sharing + fallback, multi-recipient checklist), lazy `pdfmake` download, and 80mm Print.
 */
export function ReceiptActions({ receipt, locale, shareUrl, tenantSlug, receiptId, donorMobile }: ReceiptActionsProps) {
  const t = useTranslations('receipt');
  const [downloading, setDownloading] = useState(false);
  const [pdfErr, setPdfErr] = useState<string | null>(null);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);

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

  async function handleDownloadPdf() {
    if (downloading) return;
    setPdfErr(null);
    setDownloading(true);
    try {
      const { downloadReceiptPdf } = await import('@/lib/pdf/receipt-pdf');
      await downloadReceiptPdf(receipt, locale, shareUrl, pdfLabels);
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

  return (
    <div className="no-print flex flex-col gap-3">
      {pdfErr && <ErrorState title={pdfErr} />}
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
