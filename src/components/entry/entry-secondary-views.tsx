'use client';

import type { AbstractIntlMessages } from 'next-intl';
import type { EntryMode } from '@/components/fund/fund-pills-controls';
import { formatPaperSlipDisplay } from '@/lib/receipt-book-page';
import type { DonorDto } from '@/server/donors/service';
import type {
  EntryFundOption,
  EntryHeadOption,
  EntryPaymentMethodOption,
  EntrySubtypeOption,
  GoodsUnitOption,
} from '@/server/reports/entry-options';
import { DonorCombobox } from './donor-combobox';
import { EntryConfirmation } from './entry-confirmation';
import type { EntryGoodsDraft, EntryLabelKey } from './entry-form-labels';
import { EntryLocale } from './entry-locale';
import { EntryReceiptCard, type EntryReceiptSummary } from './entry-receipt-card';
import { EntryDetails, EntryPaymentMethods, GoodsFields } from './entry-secondary-fields';

type EntrySecondaryViewProps =
  | {
      view: 'receipt';
      locale: 'bn' | 'en';
      messages: AbstractIntlMessages;
      summary: EntryReceiptSummary;
      onAnother(): void;
    }
  | {
      view: 'confirm';
      locale: 'bn' | 'en';
      messages: AbstractIntlMessages;
      mode: EntryMode;
      kind: 'income' | 'expense';
      amountPoisha: number | null;
      goods: EntryGoodsDraft;
      goodsConfirmQtyDisplay: string;
      goodsEstimatedPoisha: number | null;
      selectedFund?: EntryFundOption;
      selectedHead?: EntryHeadOption;
      selectedSubtype?: EntrySubtypeOption;
      selectedMethod?: EntryPaymentMethodOption;
      date: string;
      selectedDonor: DonorDto | null;
      payerName: string;
      paperSlip?: { canonical: string; bookNumber: string } | null;
      attachmentCount: number;
      submitting: boolean;
      serverErr: string | null;
      onClose(): void;
      onConfirm(): void;
    }
  | {
      view: 'details';
      locale: 'bn' | 'en';
      messages: AbstractIntlMessages;
      slug: string;
      writable: boolean;
      canIssuePin: boolean;
      showDonor: boolean;
      options: { isCollector: boolean; today: string; minDate: string };
      entryDate: string;
      memo: string;
      selectedDonor: DonorDto | null;
      payerName: string;
      setEntryDate(value: string): void;
      setMemo(value: string): void;
      onSelectDonor(donor: DonorDto | null): void;
      onPayerNameChange(next: string): void;
      t(key: EntryLabelKey): string;
    }
  | {
      view: 'goods';
      locale: 'bn' | 'en';
      units: readonly GoodsUnitOption[];
      goods: EntryGoodsDraft;
      unitId: string;
      onGoodsChange(patch: Partial<EntryGoodsDraft>): void;
      t(key: EntryLabelKey): string;
    }
  | {
      view: 'paymentMethods';
      methods: readonly EntryPaymentMethodOption[];
      label: string;
      paymentMethodId: string;
      setPaymentMethodId(id: string): void;
    };

/**
 * Single lazy-loaded module bundling secondary entry controls (payment methods, goods fields,
 * date/donor details, confirmation sheet, and receipt card) so initial `/entry` JS stays under budget.
 */
export default function EntrySecondaryView(props: EntrySecondaryViewProps) {
  switch (props.view) {
    case 'receipt':
      return (
        <EntryLocale locale={props.locale} messages={props.messages}>
          <EntryReceiptCard summary={props.summary} onAnother={props.onAnother} />
        </EntryLocale>
      );
    case 'confirm':
      return (
        <EntryLocale locale={props.locale} messages={props.messages}>
          <EntryConfirmation
            locale={props.locale}
            mode={props.mode}
            kind={props.kind}
            amountPoisha={props.amountPoisha}
            goodsDescription={props.goods.description}
            goodsConfirmQtyDisplay={props.goodsConfirmQtyDisplay}
            goodsEstimatedPoisha={props.goodsEstimatedPoisha}
            goodsLocation={props.goods.location}
            selectedFund={props.selectedFund}
            selectedHead={props.selectedHead}
            selectedSubtype={props.selectedSubtype}
            selectedMethod={props.selectedMethod}
            date={props.date}
            selectedDonor={props.selectedDonor}
            payerName={props.payerName}
            paperSlipDisplay={props.paperSlip ? formatPaperSlipDisplay(props.paperSlip.canonical, props.paperSlip.bookNumber, props.locale) : null}
            attachmentCount={props.attachmentCount}
            submitting={props.submitting}
            serverErr={props.serverErr}
            onClose={props.onClose}
            onConfirm={props.onConfirm}
          />
        </EntryLocale>
      );
    case 'details':
      return (
        <EntryDetails
          options={props.options}
          entryDate={props.entryDate}
          memo={props.memo}
          setEntryDate={props.setEntryDate}
          setMemo={props.setMemo}
          t={props.t}
        >
          {props.showDonor && (
            <EntryLocale locale={props.locale} messages={props.messages}>
              <DonorCombobox
                slug={props.slug}
                locale={props.locale}
                writable={props.writable}
                canIssuePin={props.canIssuePin}
                selectedDonor={props.selectedDonor}
                payerName={props.payerName}
                onSelectDonor={props.onSelectDonor}
                onPayerNameChange={props.onPayerNameChange}
              />
            </EntryLocale>
          )}
        </EntryDetails>
      );
    case 'goods':
      return (
        <GoodsFields
          units={props.units}
          locale={props.locale}
          goodsDescription={props.goods.description}
          goodsQuantityRaw={props.goods.quantityRaw}
          unitId={props.unitId}
          goodsEstimatedRaw={props.goods.estimatedRaw}
          goodsLocation={props.goods.location}
          setGoodsDescription={(description) => props.onGoodsChange({ description })}
          setGoodsQuantityRaw={(quantityRaw) => props.onGoodsChange({ quantityRaw })}
          setGoodsUnitId={(unitId) => props.onGoodsChange({ unitId })}
          setGoodsEstimatedRaw={(estimatedRaw) => props.onGoodsChange({ estimatedRaw })}
          setGoodsLocation={(location) => props.onGoodsChange({ location })}
          t={props.t}
        />
      );
    case 'paymentMethods':
      return (
        <EntryPaymentMethods
          methods={props.methods}
          label={props.label}
          paymentMethodId={props.paymentMethodId}
          setPaymentMethodId={props.setPaymentMethodId}
        />
      );
  }
}
