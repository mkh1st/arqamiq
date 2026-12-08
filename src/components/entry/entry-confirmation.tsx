'use client';

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { EntryMode } from '@/components/fund/fund-pills';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { trimText } from '@/lib/text';
import type { DonorDto } from '@/server/donors/service';
import type { EntryFundOption, EntryHeadOption, EntryPaymentMethodOption, EntrySubtypeOption } from '@/server/reports/entry-options';

interface EntryConfirmationProps {
  locale: 'bn' | 'en';
  mode: EntryMode;
  kind: 'income' | 'expense';
  amountPoisha: number | null;
  goodsDescription: string;
  goodsConfirmQtyDisplay: string;
  goodsEstimatedPoisha: number | null;
  goodsLocation: string;
  selectedFund?: EntryFundOption;
  selectedHead?: EntryHeadOption;
  selectedSubtype?: EntrySubtypeOption;
  selectedMethod?: EntryPaymentMethodOption;
  date: string;
  selectedDonor: DonorDto | null;
  payerName: string;
  paperSlipDisplay?: string | null;
  attachmentCount: number;
  submitting: boolean;
  serverErr: string | null;
  onClose(): void;
  onConfirm(): void;
}

export function EntryConfirmation({
  locale, mode, kind, amountPoisha, goodsDescription, goodsConfirmQtyDisplay, goodsEstimatedPoisha, goodsLocation,
  selectedFund, selectedHead, selectedSubtype, selectedMethod, date, selectedDonor, payerName, paperSlipDisplay, attachmentCount,
  submitting, serverErr, onClose, onConfirm,
}: EntryConfirmationProps) {
  const t = useTranslations('entry');
  const tUi = useTranslations('ui');
  const tRcpt = useTranslations('receipt');
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={mode === 'goods' ? t('goodsConfirmTitle') : t('confirmTitle')}
      description={mode === 'goods' ? t('goodsConfirmDesc') : t('confirmDesc')}
      closeLabel={t('closeConfirm')}
    >
      <div className="flex flex-col gap-4 pb-2">
        <div className="flex flex-col items-center gap-1 rounded-xl bg-slate-50 px-4 py-3 text-center">
          {mode === 'goods' ? (
            <>
              <span data-testid="confirm-goods-summary" className="text-base font-bold text-goods">
                {trimText(goodsDescription)} · {goodsConfirmQtyDisplay}
              </span>
              {goodsEstimatedPoisha !== null ? (
                <Money
                  value={goodsEstimatedPoisha}
                  locale={locale}
                  kind="goods"
                  kindLabel={tUi('moneyKind.goods')}
                  className="text-xl"
                />
              ) : (
                <span className="text-xs font-medium text-slate-600">{t('receipt.unvaluedNote')}</span>
              )}
            </>
          ) : (
            amountPoisha !== null && (
              <Money
                value={amountPoisha}
                locale={locale}
                kind={kind}
                kindLabel={tUi(`moneyKind.${kind}`)}
                className="text-2xl"
              />
            )
          )}
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <dt className="text-slate-500">{t('confirmFields.fund')}</dt>
          <dd className="text-right font-medium text-slate-900">
            {selectedFund ? displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, locale) : '—'}
          </dd>
          <dt className="text-slate-500">{t('confirmFields.type')}</dt>
          <dd className="text-right font-medium text-slate-900">
            {mode === 'goods' ? t('types.goodsReceive') : t(`types.${kind}`)}
          </dd>
          <dt className="text-slate-500">{t('confirmFields.head')}</dt>
          <dd className="text-right font-medium text-slate-900">
            {selectedHead ? displayName({ name: selectedHead.name, nameBn: selectedHead.nameBn }, locale) : '—'}
            {selectedSubtype ? ` · ${displayName({ name: selectedSubtype.name, nameBn: selectedSubtype.nameBn }, locale)}` : ''}
          </dd>
          {mode === 'goods' ? (
            <>
              <dt className="text-slate-500">{tRcpt('labels.goodsItem')}</dt>
              <dd className="text-right font-medium text-slate-900">{trimText(goodsDescription)}</dd>
              <dt className="text-slate-500">{tRcpt('labels.goodsQuantity')}</dt>
              <dd className="text-right font-medium tabular-nums text-slate-900">{goodsConfirmQtyDisplay}</dd>
              {trimText(goodsLocation) && (
                <>
                  <dt className="text-slate-500">{tRcpt('labels.location')}</dt>
                  <dd className="text-right font-medium text-slate-900">{trimText(goodsLocation)}</dd>
                </>
              )}
            </>
          ) : (
            <>
              <dt className="text-slate-500">{t('confirmFields.method')}</dt>
              <dd className="text-right font-medium text-slate-900">{selectedMethod?.label ?? '—'}</dd>
            </>
          )}
          <dt className="text-slate-500">{t('confirmFields.date')}</dt>
          <dd className="text-right font-medium tabular-nums text-slate-900">
            {date}
          </dd>
          {(mode === 'goods' || kind === 'income') && (selectedDonor || payerName.trim()) && (
            <>
              <dt className="text-slate-500">{t('confirmFields.payer')}</dt>
              <dd className="text-right font-medium text-slate-900">
                {selectedDonor
                  ? `${displayName({ name: selectedDonor.name, nameBn: selectedDonor.nameBn }, locale)} (${selectedDonor.donorCode})`
                  : payerName.trim()}
              </dd>
            </>
          )}
          {paperSlipDisplay && (
            <>
              <dt className="text-slate-500">{t('confirmFields.slip')}</dt>
              <dd data-testid="confirm-slip" className="text-right font-medium tabular-nums text-slate-900">
                {paperSlipDisplay}
              </dd>
            </>
          )}
          {attachmentCount > 0 && (
            <>
              <dt className="text-slate-500">{t('confirmFields.attachments')}</dt>
              <dd className="text-right font-medium tabular-nums text-slate-900">{attachmentCount}</dd>
            </>
          )}
        </dl>

        {serverErr && <ErrorState title={serverErr} />}

        <Button
          type="button"
          size="lg"
          data-testid="entry-confirm-btn"
          disabled={submitting}
          onClick={onConfirm}
          className="w-full"
        >
          {submitting && <Loader2 aria-hidden="true" className="size-5 animate-spin" />}
          <span>{submitting ? t('saving') : t('confirmAction')}</span>
        </Button>
      </div>
    </BottomSheet>
  );
}
