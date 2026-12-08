import type { AbstractIntlMessages } from 'next-intl';
import type { UploadPickerLabels } from '@/components/upload/attachment-picker-core';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';

export const QUICK_AMOUNTS = [100, 500, 1000, 5000] as const;

export const ENTRY_LABEL_KEYS = [
  'amountErrors.invalid',
  'amountErrors.mustBePositive',
  'amountErrors.required',
  'amountErrors.tooLarge',
  'amountErrors.tooManyDecimals',
  'amountLabel',
  'attachmentSection',
  'amountPlaceholder',
  'dateLabel',
  'dateLockedToday',
  'detailsToggle',
  'goodsDescriptionLabel',
  'goodsDescriptionPlaceholder',
  'goodsErrors.descriptionRequired',
  'goodsErrors.unitRequired',
  'goodsEstimatedValueHint',
  'goodsEstimatedValueLabel',
  'goodsEstimatedValuePlaceholder',
  'goodsLocationLabel',
  'goodsLocationPlaceholder',
  'goodsQuantityLabel',
  'goodsQuantityPlaceholder',
  'goodsStep2Title',
  'goodsUnitLabel',
  'headLabel',
  'memoLabel',
  'memoPlaceholder',
  'noHeads',
  'paymentMethodLabel',
  'quantityErrors.invalid',
  'quantityErrors.mustBePositive',
  'quantityErrors.required',
  'quantityErrors.tooLarge',
  'quantityErrors.tooManyDecimals',
  'readOnlyNotice',
  'reviewSubmit',
  'searchChipPlaceholder',
  'slipBookMatched',
  'slipNoActiveBook',
  'slipNumber',
  'slipPageAlreadyUsed',
  'slipPageInvalid',
  'slipPageOutOfRange',
  'step1Title',
  'step2Title',
  'subtypeLabel',
  'typeLabel',
  'types.expense',
  'types.goodsReceive',
  'types.income',
  'voucherRequiredError',
  'voucherSection',
] as const;

export type EntryLabelKey = (typeof ENTRY_LABEL_KEYS)[number];

export interface EntryGoodsDraft {
  description: string;
  quantityRaw: string;
  unitId: string;
  estimatedRaw: string;
  location: string;
}

export interface EntryFormLabels {
  text: Record<EntryLabelKey, string>;
  ledgerErrors: Record<LedgerErrorCode, string>;
  fundLabel: string;
  restrictedLabel: string;
  modeLabel: string;
  moneyLabel: string;
  goodsLabel: string;
  loading: string;
  voucherThreshold: string;
  quickAmounts: { amount: number; label: string }[];
  uploads: UploadPickerLabels;
  optionalMessages: AbstractIntlMessages;
}
