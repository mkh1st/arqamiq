import { AlertTriangle, Package, ShieldCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { BanglaQrCard } from '@/components/payments/bangla-qr-card';
import { Money } from '@/components/ui/money';
import { amountInWords } from '@/lib/bn-words';
import { displayName } from '@/lib/display-name';
import { formatQuantity } from '@/lib/goods';
import { formatTaka } from '@/lib/money';
import { buildQrSvgPath } from '@/lib/qr';
import { formatPaperSlipDisplay } from '@/lib/receipt-book-page';
import type { PublicReceiptDto } from '@/server/ledger/receipts';
import { ReceiptActions } from './receipt-actions';

export interface ReceiptViewProps {
  receipt: PublicReceiptDto;
  locale: 'bn' | 'en';
  shareUrl: string;
  /** Shown only on authenticated staff views, never on `/receipt/[token]`. */
  staffMemo?: string | null;
  slipNumber?: string | null;
  receiptBookNumber?: string | null;
  attachmentSrc?: string;
  otherAttachmentSources?: string[];
  /** Passed only on authenticated staff views so share auditing & donor lookup work safely. */
  tenantSlug?: string;
  receiptId?: string;
  donorMobile?: string | null;
  canRotateLink?: boolean;
}

/**
 * Shared 80mm-print-friendly & mobile-first receipt presentation.
 * Used identically on `/[locale]/receipt/[token]` (public verification) and `/t/[slug]/receipts/[id]` (staff).
 */
export async function ReceiptView({
  receipt,
  locale,
  shareUrl,
  staffMemo,
  slipNumber,
  receiptBookNumber,
  attachmentSrc,
  otherAttachmentSources,
  tenantSlug,
  receiptId,
  donorMobile,
  canRotateLink,
}: ReceiptViewProps) {
  const t = await getTranslations('receipt');
  const tUi = await getTranslations('ui');

  const inst = displayName({ name: receipt.institutionName, nameBn: receipt.institutionNameBn }, locale);
  const fund = displayName({ name: receipt.fundName, nameBn: receipt.fundNameBn }, locale);
  const head = displayName({ name: receipt.headName, nameBn: receipt.headNameBn }, locale);
  const subtype = receipt.subtypeName ? displayName({ name: receipt.subtypeName, nameBn: receipt.subtypeNameBn }, locale) : null;
  const goods = receipt.goods;
  const isGoods = receipt.type === 'goods_receipt' && goods !== null;
  const isLoan = receipt.type === 'loan_receive' || receipt.type === 'loan_collect';
  const isUnvaluedGoods = isGoods && !goods.isValued;
  const goodsUnitLabel = goods ? displayName({ name: goods.unitName, nameBn: goods.unitNameBn }, locale) : '';
  const goodsQtyDisplay = goods ? `${formatQuantity(goods.quantityMilli, locale)} ${goodsUnitLabel}` : '';
  const words = !isUnvaluedGoods ? amountInWords(receipt.amount, locale) : null;
  const partyDisplay = receipt.partyName
    ? displayName({ name: receipt.partyName, nameBn: receipt.partyNameBn ?? null }, locale)
    : receipt.payerName;
  const donorDisplay = receipt.donorName ?? receipt.payerName;
  const slipDisplay = formatPaperSlipDisplay(slipNumber, receiptBookNumber, locale);
  const qr = buildQrSvgPath(shareUrl);

  return (
    <div className="flex flex-col gap-5">
      {receipt.isVoided && (
        <div
          role="status"
          data-testid="receipt-void-notice"
          className="no-print flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-sm font-medium text-rose-900"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-expense" />
          <span>{t('voidNotice')}</span>
        </div>
      )}

      <article
        data-testid="receipt-card"
        className="print-receipt relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        {receipt.isVoided && (
          <div
            data-testid="receipt-void-watermark"
            className="pointer-events-none mb-3 flex items-center justify-center rounded-lg border-2 border-dashed border-rose-400 bg-rose-50/80 py-2 text-center text-lg font-bold tracking-wide text-rose-700 -rotate-2"
          >
            {t('voidWatermark')}
          </div>
        )}

        <header className="flex flex-col items-center gap-1 border-b border-dashed border-slate-200 pb-4 text-center">
          {receipt.institutionLogoSrc && (
            // eslint-disable-next-line @next/next/no-img-element -- Institution logos are already compressed.
            <img src={receipt.institutionLogoSrc} alt="" width={56} height={56} data-testid="receipt-institution-logo"
              className="mb-1 size-14 object-contain" />
          )}
          <div className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            <span>{t('verifiedLabel')}</span>
          </div>
          <h1 data-testid="receipt-institution" className="mt-1 text-xl font-bold text-slate-900">
            {inst}
          </h1>
          <p className="text-sm text-slate-600">{receipt.institutionAddress}</p>
          <p data-testid="receipt-title" className="mt-1 max-w-full break-words text-xs font-semibold tracking-wider text-slate-500">
            {slipDisplay ? `${t('title')} / ${slipDisplay}` : t('title')}
          </p>
        </header>

        <div className="my-4 flex flex-col items-center gap-1 rounded-xl bg-slate-50/80 px-4 py-3 text-center">
          {isGoods && goods ? (
            <>
              <div
                data-testid="receipt-goods-summary"
                className="inline-flex items-center gap-1.5 text-lg font-bold text-goods"
              >
                <Package aria-hidden="true" className="size-5 shrink-0" />
                <span>
                  {goods.description} · {goodsQtyDisplay}
                </span>
              </div>
              {goods.isValued ? (
                <>
                  <Money
                    value={receipt.amount}
                    locale={locale}
                    kind="goods"
                    kindLabel={tUi('moneyKind.goods')}
                    showSign={false}
                    className="mt-1 text-xl text-goods"
                  />
                  {words && (
                    <p data-testid="receipt-words" className="text-sm text-slate-700">
                      {t('labels.inWords')}: {words}
                    </p>
                  )}
                </>
              ) : (
                <p data-testid="receipt-unvalued-badge" className="mt-0.5 text-xs font-medium text-slate-600">
                  {t('labels.unvaluedMemo')}
                </p>
              )}
            </>
          ) : (
            <>
              <Money
                value={receipt.amount}
                locale={locale}
                kind={isLoan ? 'neutral' : 'income'}
                kindLabel={tUi(isLoan ? 'moneyKind.neutral' : 'moneyKind.income')}
                showSign={false}
                className={isLoan ? 'text-2xl text-slate-900' : 'text-2xl text-brand'}
              />
              {words && (
                <p data-testid="receipt-words" className="text-sm text-slate-700">
                  {t('labels.inWords')}: {words}
                </p>
              )}
            </>
          )}
        </div>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-sm">
          <dt className="text-slate-500">{t('labels.receiptNo')}</dt>
          <dd data-testid="receipt-no" className="text-right font-semibold tabular-nums text-slate-900">
            {receipt.receiptNo}
          </dd>

          <dt className="text-slate-500">{t('labels.date')}</dt>
          <dd className="text-right font-medium tabular-nums text-slate-900">{receipt.entryDate}</dd>

          <dt className="text-slate-500">{t('labels.fund')}</dt>
          <dd className="text-right font-medium text-slate-900">{fund}</dd>

          {isLoan ? (
            <>
              <dt className="text-slate-500">{t('labels.purpose')}</dt>
              <dd data-testid="receipt-loan-type" className="text-right font-medium text-slate-900">
                {receipt.type === 'loan_receive' ? t('labels.loanReceive') : t('labels.loanCollect')}
              </dd>
            </>
          ) : (
            <>
              <dt className="text-slate-500">{t('labels.head')}</dt>
              <dd className="text-right font-medium text-slate-900">
                {head}
                {subtype ? ` · ${subtype}` : ''}
              </dd>
            </>
          )}

          {isGoods && goods && (
            <>
              <dt className="text-slate-500">{t('labels.goodsItem')}</dt>
              <dd data-testid="receipt-goods-desc" className="text-right font-medium text-slate-900">
                {goods.description}
              </dd>
              <dt className="text-slate-500">{t('labels.goodsQuantity')}</dt>
              <dd data-testid="receipt-goods-qty" className="text-right font-medium tabular-nums text-slate-900">
                {goodsQtyDisplay}
              </dd>
            </>
          )}

          {receipt.paymentMethodLabel && (
            <>
              <dt className="text-slate-500">{t('labels.method')}</dt>
              <dd className="text-right font-medium text-slate-900">{receipt.paymentMethodLabel}</dd>
            </>
          )}

          {isLoan && partyDisplay ? (
            <>
              <dt className="text-slate-500">{t('labels.party')}</dt>
              <dd data-testid="receipt-party" className="text-right font-medium text-slate-900">
                {partyDisplay}
              </dd>
            </>
          ) : (
            donorDisplay && (
              <>
                <dt className="text-slate-500">{t('labels.payer')}</dt>
                <dd className="text-right font-medium text-slate-900">{donorDisplay}</dd>
              </>
            )
          )}

          {receipt.donorCode && (
            <>
              <dt className="text-slate-500">{t('labels.donorId')}</dt>
              <dd className="text-right font-medium tabular-nums text-slate-900">{receipt.donorCode}</dd>
            </>
          )}

          <dt className="text-slate-500">{t('labels.collector')}</dt>
          <dd className="text-right font-medium text-slate-900">{receipt.collectorName || '—'}</dd>

          {receipt.pledgePeriods && receipt.pledgePeriods.length > 0 && (
            <>
              <dt className="text-slate-500">{t('labels.pledgePeriods')}</dt>
              <dd data-testid="receipt-pledge-periods" className="text-right font-medium tabular-nums text-slate-900">
                {receipt.pledgePeriods.join(', ')}
              </dd>
            </>
          )}

          {receipt.extraDonationAmount !== undefined && receipt.extraDonationAmount > 0 && (
            <>
              <dt className="text-slate-500">{t('labels.extraDonation')}</dt>
              <dd data-testid="receipt-extra-donation" className="text-right font-semibold tabular-nums text-brand">
                {formatTaka(receipt.extraDonationAmount, locale)}
              </dd>
            </>
          )}

          {staffMemo && (
            <>
              <dt className="text-slate-500">{t('labels.memo')}</dt>
              <dd className="text-right font-medium text-slate-900">{staffMemo}</dd>
            </>
          )}
        </dl>

        <footer className="mt-5 flex items-center gap-4 border-t border-dashed border-slate-200 pt-4">
          <svg
            role="img"
            aria-label={t('labels.verifyScan')}
            data-testid="receipt-qr"
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            className="size-20 shrink-0 rounded border border-slate-200 bg-white p-1 text-slate-900"
          >
            <path d={qr.path} fill="currentColor" />
          </svg>
          <div className="min-w-0 flex-1 space-y-2">
            {attachmentSrc && (
              // eslint-disable-next-line @next/next/no-img-element
              <img data-testid="receipt-attachment" src={attachmentSrc} alt={t('labels.attachment')}
                className="h-20 w-full rounded border border-slate-200 bg-white object-contain" />
            )}
            <p className="text-xs leading-relaxed text-slate-600">{t('labels.verifyScan')}</p>
          </div>
        </footer>

        {!!otherAttachmentSources?.length && (
          <ul className="no-print mt-3 flex flex-wrap gap-2">
            {otherAttachmentSources.map((src, index) => (
              <li key={src}>
                <a href={src} target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm text-brand">
                  {t('labels.attachmentLink', { index: index + 1 })}
                </a>
              </li>
            ))}
          </ul>
        )}

        {receipt.banglaQr && (
          <div data-testid="receipt-bangla-qr" className="no-print mt-4 border-t border-dashed border-slate-200 pt-4">
            <p className="mb-2 text-xs font-semibold text-slate-600">{t('labels.banglaQrSection')}</p>
            <BanglaQrCard item={receipt.banglaQr} className="shadow-none" />
          </div>
        )}
      </article>

      <ReceiptActions
        receipt={receipt}
        locale={locale}
        shareUrl={shareUrl}
        slipNumber={slipNumber}
        receiptBookNumber={receiptBookNumber}
        attachmentSrc={attachmentSrc}
        tenantSlug={tenantSlug}
        receiptId={receiptId}
        donorMobile={donorMobile}
        canRotateLink={canRotateLink}
      />
    </div>
  );
}
