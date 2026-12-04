import type { Content, TDocumentDefinitions, TFontContainer } from 'pdfmake/interfaces';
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

const BENGALI_RUNS = /[\u0964\u0965\u0980-\u09ff\u200c\u200d]+|[^\u0964\u0965\u0980-\u09ff\u200c\u200d]+/gu;
const BENGALI = /[\u0964\u0965\u0980-\u09ff]/u;

function receiptText(value: string) {
  return value.match(BENGALI_RUNS)?.map((text) => ({
    text,
    font: BENGALI.test(text) ? 'NotoSansBengali' : 'Helvetica',
  })) ?? '';
}

/** Builds the pure `pdfmake` document definition using embedded `NotoSansBengali` (no bold/italic duplicate font needed). */
export function buildReceiptDocDefinition(
  receipt: PublicReceiptDto,
  locale: 'bn' | 'en',
  shareUrl: string,
  labels: ReceiptPdfLabels,
  attachmentImage?: string,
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
      { text: receiptText(labels.receiptNoLabel), color: '#475569' },
      { text: receiptText(receipt.receiptNo), alignment: 'right' },
    ],
    [
      { text: receiptText(labels.dateLabel), color: '#475569' },
      { text: receiptText(receipt.entryDate), alignment: 'right' },
    ],
    [
      { text: receiptText(labels.fundLabel), color: '#475569' },
      { text: receiptText(fund), alignment: 'right' },
    ],
    isLoan
      ? [
          { text: receiptText(labels.purposeLabel ?? labels.headLabel), color: '#475569' },
          {
            text: receiptText(
              receipt.type === 'loan_receive'
                ? (labels.loanReceiveLabel ?? (locale === 'bn' ? 'ঋণ গ্রহণ' : 'Loan received'))
                : (labels.loanCollectLabel ?? (locale === 'bn' ? 'ঋণ আদায়' : 'Loan collected'))),
            alignment: 'right',
          },
        ]
      : [
          { text: receiptText(labels.headLabel), color: '#475569' },
          { text: receiptText(subtype ? `${head} · ${subtype}` : head), alignment: 'right' },
        ],
  ];

  if (goods) {
    rows.push(
      [
        { text: receiptText(labels.goodsItemLabel ?? (locale === 'bn' ? 'পণ্য' : 'Goods')), color: '#475569' },
        { text: receiptText(goods.description), alignment: 'right' },
      ],
      [
        { text: receiptText(labels.goodsQuantityLabel ?? (locale === 'bn' ? 'পরিমাণ' : 'Quantity')), color: '#475569' },
        { text: receiptText(goodsQtyDisplay), alignment: 'right' },
      ],
    );
  }

  if (receipt.paymentMethodLabel) {
    rows.push([
      { text: receiptText(labels.methodLabel), color: '#475569' },
      { text: receiptText(receipt.paymentMethodLabel), alignment: 'right' },
    ]);
  }

  rows.push([
    { text: receiptText(isLoan ? (labels.partyLabel ?? labels.payerLabel) : labels.payerLabel), color: '#475569' },
    { text: receiptText(donorDisplay), alignment: 'right' },
  ]);

  if (receipt.donorCode) {
    rows.push([
      { text: receiptText(labels.donorIdLabel), color: '#475569' },
      { text: receiptText(receipt.donorCode), alignment: 'right' },
    ]);
  }

  rows.push([
    { text: receiptText(labels.collectorLabel), color: '#475569' },
    { text: receiptText(receipt.collectorName || '—'), alignment: 'right' },
  ]);

  const content: Content[] = [
    { text: receiptText(inst), fontSize: 15, alignment: 'center', color: '#134e35', margin: [0, 0, 0, 2] },
    { text: receiptText(receipt.institutionAddress), fontSize: 9, alignment: 'center', color: '#475569', margin: [0, 0, 0, 8] },
    {
      text: receiptText(labels.receiptTitle),
      fontSize: 11,
      alignment: 'center',
      color: '#0f172a',
      margin: [0, 0, 0, 10],
    },
  ];

  if (receipt.isVoided) {
    content.push({
      text: receiptText(labels.voidWatermark),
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
              { text: receiptText(goods.description), fontSize: 11, color: '#475569' },
              { text: receiptText(goodsQtyDisplay), fontSize: 13, alignment: 'right', color: '#7c2d12' },
            ],
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 0, 0, 4],
      },
      {
        text: receiptText(labels.unvaluedMemoLabel ?? (locale === 'bn' ? 'অমূল্যায়িত পণ্য মেমো রসিদ' : 'Unvalued goods memo receipt')),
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
              { text: receiptText(labels.amountLabel), fontSize: 10, color: '#475569' },
              { text: receiptText(amountText), fontSize: 14, alignment: 'right', color: '#134e35' },
            ],
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 0, 0, 4],
      },
      { text: receiptText(`${labels.inWordsLabel}: ${words}`), fontSize: 9, color: '#334155', margin: [0, 0, 0, 10] },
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
        { qr: shareUrl, fit: 72, width: 72 },
        {
          stack: [
            ...(attachmentImage ? [{ image: attachmentImage, fit: [172, 72] as [number, number] }] : []),
            { text: receiptText(labels.verifyScanLabel), fontSize: 8.5, color: '#475569', margin: [0, 5, 0, 0] },
          ],
          margin: [10, 0, 0, 0],
        },
      ],
    },
  );

  return {
    pageSize: 'A5',
    pageMargins: [24, 24, 24, 24],
    defaultStyle: { font: 'NotoSansBengali', fontSize: 10 },
    watermark: receipt.isVoided ? {
      text: labels.voidWatermark.split(' / ')[locale === 'bn' ? 0 : 1] ?? labels.voidWatermark,
      font: locale === 'bn' ? 'NotoSansBengali' : 'Helvetica',
      color: '#e11d48',
      opacity: 0.2,
    } : undefined,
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

async function loadReceiptImage(src: string): Promise<string> {
  const response = await fetch(src);
  if (!response.ok) throw new Error('Receipt attachment could not be loaded');
  const image = await createImageBitmap(await response.blob());
  try {
    const scale = Math.min(1, 480 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Receipt attachment could not be converted');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.75);
  } finally {
    image.close();
  }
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
  attachmentImage?: string,
): Promise<Blob> {
  const [pdfMakeMod, fontBase64, helvetica] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    loadBengaliFontBase64(),
    // @ts-expect-error pdfmake does not declare its standard-font browser containers.
    import('pdfmake/build/standard-fonts/Helvetica.js') as Promise<{ default: TFontContainer }>,
  ]);

  const pdfMake = (pdfMakeMod.default ?? pdfMakeMod) as typeof import('pdfmake');
  pdfMake.addVirtualFileSystem({ 'NotoSansBengali-Regular.ttf': fontBase64 });
  pdfMake.addFontContainer(helvetica.default);
  pdfMake.setFonts({
    Helvetica: { normal: 'Helvetica' },
    NotoSansBengali: {
      normal: 'NotoSansBengali-Regular.ttf',
      bold: 'NotoSansBengali-Regular.ttf',
      italics: 'NotoSansBengali-Regular.ttf',
      bolditalics: 'NotoSansBengali-Regular.ttf',
    },
  });

  const def = buildReceiptDocDefinition(receipt, locale, shareUrl, labels, attachmentImage);
  return pdfMake.createPdf(def).getBlob();
}

/** Generates the receipt PDF and downloads it to the device. */
export async function downloadReceiptPdf(
  receipt: PublicReceiptDto,
  locale: 'bn' | 'en',
  shareUrl: string,
  labels: ReceiptPdfLabels,
  attachmentSrc?: string,
): Promise<{ attachmentMissing: boolean }> {
  const attachmentImage = attachmentSrc ? await loadReceiptImage(attachmentSrc).catch(() => undefined) : undefined;
  const blob = await generateReceiptPdfBlob(receipt, locale, shareUrl, labels, attachmentImage);
  triggerBlobDownload(blob, `${receipt.receiptNo}.pdf`);
  return { attachmentMissing: !!attachmentSrc && !attachmentImage };
}
