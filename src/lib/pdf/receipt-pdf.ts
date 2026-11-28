import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { amountInWords } from '@/lib/bn-words';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import type { PublicReceiptDto } from '@/server/ledger/receipts';

export interface ReceiptPdfLabels {
  receiptTitle: string;
  voidWatermark: string;
  receiptNoLabel: string;
  dateLabel: string;
  fundLabel: string;
  headLabel: string;
  methodLabel: string;
  payerLabel: string;
  donorIdLabel: string;
  amountLabel: string;
  inWordsLabel: string;
  collectorLabel: string;
  verifyScanLabel: string;
  goodsItemLabel?: string;
  goodsQuantityLabel?: string;
  unvaluedMemoLabel?: string;
  purposeLabel?: string;
  partyLabel?: string;
  loanReceiveLabel?: string;
  loanCollectLabel?: string;
}

/** Builds the pure `pdfmake` document definition using embedded `NotoSansBengali` (no bold/italic duplicate font needed). */
export function buildReceiptDocDefinition(
  receipt: PublicReceiptDto,
  locale: 'bn' | 'en',
  shareUrl: string,
  labels: ReceiptPdfLabels,
): TDocumentDefinitions {
  const inst = displayName({ name: receipt.institutionName, nameBn: receipt.institutionNameBn }, locale);
  const fund = displayName({ name: receipt.fundName, nameBn: receipt.fundNameBn }, locale);
  const head = displayName({ name: receipt.headName, nameBn: receipt.headNameBn }, locale);
  const subtype = receipt.subtypeName ? displayName({ name: receipt.subtypeName, nameBn: receipt.subtypeNameBn }, locale) : null;
  const goods = receipt.goods;
  const isLoan = receipt.type === 'loan_receive' || receipt.type === 'loan_collect';
  const isUnvaluedGoods = receipt.type === 'goods_receipt' && goods !== null && !goods.isValued;
  const goodsQtyDisplay = goods
    ? `${formatQuantity(goods.quantityMilli, locale)} ${displayName({ name: goods.unitName, nameBn: goods.unitNameBn }, locale)}`
    : '';
  const amountText = formatTaka(receipt.amount, locale);
  const words = !isUnvaluedGoods ? amountInWords(receipt.amount, locale) : '';
  const donorDisplay = receipt.partyName
    ? displayName({ name: receipt.partyName, nameBn: receipt.partyNameBn ?? null }, locale)
    : (receipt.donorName ?? receipt.payerName ?? '—');

  const rows: Content[][] = [
    [
      { text: labels.receiptNoLabel, color: '#475569' },
      { text: receipt.receiptNo, alignment: 'right' },
    ],
    [
      { text: labels.dateLabel, color: '#475569' },
      { text: receipt.entryDate, alignment: 'right' },
    ],
    [
      { text: labels.fundLabel, color: '#475569' },
      { text: fund, alignment: 'right' },
    ],
    isLoan
      ? [
          { text: labels.purposeLabel ?? labels.headLabel, color: '#475569' },
          {
            text:
              receipt.type === 'loan_receive'
                ? (labels.loanReceiveLabel ?? (locale === 'bn' ? 'ঋণ গ্রহণ' : 'Loan received'))
                : (labels.loanCollectLabel ?? (locale === 'bn' ? 'ঋণ আদায়' : 'Loan collected')),
            alignment: 'right',
          },
        ]
      : [
          { text: labels.headLabel, color: '#475569' },
          { text: subtype ? `${head} · ${subtype}` : head, alignment: 'right' },
        ],
  ];

  if (goods) {
    rows.push(
      [
        { text: labels.goodsItemLabel ?? (locale === 'bn' ? 'পণ্য' : 'Goods'), color: '#475569' },
        { text: goods.description, alignment: 'right' },
      ],
      [
        { text: labels.goodsQuantityLabel ?? (locale === 'bn' ? 'পরিমাণ' : 'Quantity'), color: '#475569' },
        { text: goodsQtyDisplay, alignment: 'right' },
      ],
    );
  }

  if (receipt.paymentMethodLabel) {
    rows.push([
      { text: labels.methodLabel, color: '#475569' },
      { text: receipt.paymentMethodLabel, alignment: 'right' },
    ]);
  }

  rows.push([
    { text: isLoan ? (labels.partyLabel ?? labels.payerLabel) : labels.payerLabel, color: '#475569' },
    { text: donorDisplay, alignment: 'right' },
  ]);

  if (receipt.donorCode) {
    rows.push([
      { text: labels.donorIdLabel, color: '#475569' },
      { text: receipt.donorCode, alignment: 'right' },
    ]);
  }

  rows.push([
    { text: labels.collectorLabel, color: '#475569' },
    { text: receipt.collectorName || '—', alignment: 'right' },
  ]);

  const content: Content[] = [
    { text: inst, fontSize: 15, alignment: 'center', color: '#134e35', margin: [0, 0, 0, 2] },
    { text: receipt.institutionAddress, fontSize: 9, alignment: 'center', color: '#475569', margin: [0, 0, 0, 8] },
    {
      text: labels.receiptTitle,
      fontSize: 11,
      alignment: 'center',
      color: '#0f172a',
      margin: [0, 0, 0, 10],
    },
  ];

  if (receipt.isVoided) {
    content.push({
      text: labels.voidWatermark,
      fontSize: 14,
      alignment: 'center',
      color: '#e11d48',
      margin: [0, 0, 0, 8],
    });
  }

  if (isUnvaluedGoods && goods) {
    content.push(
      {
        table: {
          widths: ['*', 'auto'],
          body: [
            [
              { text: goods.description, fontSize: 11, color: '#475569' },
              { text: goodsQtyDisplay, fontSize: 13, alignment: 'right', color: '#7c2d12' },
            ],
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 0, 0, 4],
      },
      {
        text: labels.unvaluedMemoLabel ?? (locale === 'bn' ? 'অমূল্যায়িত পণ্য মেমো রসিদ' : 'Unvalued goods memo receipt'),
        fontSize: 9,
        color: '#475569',
        margin: [0, 0, 0, 10],
      },
    );
  } else {
    content.push(
      {
        table: {
          widths: ['*', 'auto'],
          body: [
            [
              { text: labels.amountLabel, fontSize: 10, color: '#475569' },
              { text: amountText, fontSize: 14, alignment: 'right', color: '#134e35' },
            ],
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 0, 0, 4],
      },
      { text: `${labels.inWordsLabel}: ${words}`, fontSize: 9, color: '#334155', margin: [0, 0, 0, 10] },
    );
  }

  content.push(
    {
      table: { widths: ['auto', '*'], body: rows },
      layout: 'lightHorizontalLines',
      fontSize: 9.5,
      margin: [0, 0, 0, 14],
    },
    {
      columns: [
        { qr: shareUrl, fit: 72 },
        { text: labels.verifyScanLabel, fontSize: 8.5, color: '#475569', margin: [10, 14, 0, 0] },
      ],
    },
  );

  return {
    pageSize: 'A5',
    pageMargins: [24, 24, 24, 24],
    defaultStyle: { font: 'NotoSansBengali', fontSize: 10 },
    watermark: receipt.isVoided ? { text: labels.voidWatermark, color: '#e11d48', opacity: 0.2 } : undefined,
    content,
  };
}

let cachedFontBase64: Promise<string> | null = null;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(''));
}

async function loadBengaliFontBase64(): Promise<string> {
  if (!cachedFontBase64) {
    cachedFontBase64 = fetch('/fonts/NotoSansBengali-Regular.ttf').then(async (res) => {
      if (!res.ok) throw new Error(`font fetch failed: ${res.status}`);
      return arrayBufferToBase64(await res.arrayBuffer());
    });
  }
  return cachedFontBase64;
}

/** Triggers a browser download from a generated Blob. */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2_000);
}

/**
 * Lazy-loads `pdfmake` and embeds the subsetted Noto Sans Bengali font on first click.
 * Never statically imported so entry/dashboard JS budgets remain small.
 */
export async function generateReceiptPdfBlob(
  receipt: PublicReceiptDto,
  locale: 'bn' | 'en',
  shareUrl: string,
  labels: ReceiptPdfLabels,
): Promise<Blob> {
  const [pdfMakeMod, fontBase64] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    loadBengaliFontBase64(),
  ]);

  const pdfMake = (pdfMakeMod.default ?? pdfMakeMod) as typeof import('pdfmake');
  pdfMake.addVirtualFileSystem({ 'NotoSansBengali-Regular.ttf': fontBase64 });
  pdfMake.setFonts({
    NotoSansBengali: {
      normal: 'NotoSansBengali-Regular.ttf',
      bold: 'NotoSansBengali-Regular.ttf',
      italics: 'NotoSansBengali-Regular.ttf',
      bolditalics: 'NotoSansBengali-Regular.ttf',
    },
  });

  const def = buildReceiptDocDefinition(receipt, locale, shareUrl, labels);
  return pdfMake.createPdf(def).getBlob();
}

/** Generates the receipt PDF and downloads it to the device. */
export async function downloadReceiptPdf(
  receipt: PublicReceiptDto,
  locale: 'bn' | 'en',
  shareUrl: string,
  labels: ReceiptPdfLabels,
): Promise<Blob> {
  const blob = await generateReceiptPdfBlob(receipt, locale, shareUrl, labels);
  triggerBlobDownload(blob, `${receipt.receiptNo}.pdf`);
  return blob;
}
