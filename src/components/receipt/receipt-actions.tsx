'use client';

import { Download, Loader2, MessageCircle, Printer } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import type { PublicReceiptDto } from '@/server/ledger/receipts';

export interface ReceiptActionsProps {
  receipt: PublicReceiptDto;
  locale: 'bn' | 'en';
  shareUrl: string;
}

/**
 * Client-only action bar for receipts: WhatsApp deep link (`wa.me`), lazy `pdfmake` download, and 80mm Print.
 */
export function ReceiptActions({ receipt, locale, shareUrl }: ReceiptActionsProps) {
  const t = useTranslations('receipt');
  const [downloading, setDownloading] = useState(false);
  const [pdfErr, setPdfErr] = useState<string | null>(null);

  const instLabel = displayName({ name: receipt.institutionName, nameBn: receipt.institutionNameBn }, locale);
  const amountLabel = formatTaka(receipt.amount, locale);
  const shareText = t('whatsappGreeting', {
    institution: instLabel,
    receiptNo: receipt.receiptNo,
    amount: amountLabel,
    url: shareUrl,
  });
  const waHref = `https://wa.me/?text=${encodeURIComponent(shareText)}`;

  async function handleDownloadPdf() {
    if (downloading) return;
    setPdfErr(null);
    setDownloading(true);
    try {
      const { downloadReceiptPdf } = await import('@/lib/pdf/receipt-pdf');
      await downloadReceiptPdf(receipt, locale, shareUrl, {
        receiptTitle: t('pdfTitle'),
        voidWatermark: t('voidWatermark'),
        receiptNoLabel: t('labels.receiptNo'),
        dateLabel: t('labels.date'),
        fundLabel: t('labels.fund'),
        headLabel: t('labels.head'),
        methodLabel: t('labels.method'),
        payerLabel: t('labels.payer'),
        donorIdLabel: t('labels.donorId'),
        amountLabel: t('labels.amount'),
        inWordsLabel: t('labels.inWords'),
        collectorLabel: t('labels.collector'),
        verifyScanLabel: t('labels.verifyScan'),
      });
    } catch {
      setPdfErr(t('pdfError'));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="no-print flex flex-col gap-3">
      {pdfErr && <ErrorState title={pdfErr} />}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Button asChild size="lg" className="w-full">
          <a href={waHref} target="_blank" rel="noopener noreferrer" data-testid="receipt-wa-link">
            <MessageCircle aria-hidden="true" className="size-4" />
            <span>{t('actions.shareWhatsapp')}</span>
          </a>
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
    </div>
  );
}
