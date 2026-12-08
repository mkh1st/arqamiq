'use client';

import type { UploadedAttachment } from '@/components/upload/upload-client';
import { displayName } from '@/lib/display-name';
import { formatQuantity, parseQuantitySafe } from '@/lib/goods';
import { formatPaperSlipDisplay } from '@/lib/receipt-book-page';
import { trimText } from '@/lib/text';
import type { DonorDto } from '@/server/donors/service';
import { postEntryAction } from '@/server/ledger/actions';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';
import { receiveGoodsAction } from '@/server/ledger/goods-actions';
import type { EntryFormOptions } from '@/server/reports/entry-options';
import type { EntryGoodsDraft, EntryLabelKey } from './entry-form-labels';
import { parseAmountSafe } from './entry-helpers';
import type { EntryReceiptSummary } from './entry-receipt-card';

export function validateAndFormatGoodsQuantity(
  raw: string,
  unit: { name: string; nameBn: string | null },
  locale: 'bn' | 'en',
):
  | { ok: true; milli: number; display: string }
  | { ok: false; error: 'required' | 'invalid' | 'tooManyDecimals' | 'tooLarge' | 'mustBePositive' } {
  const parsed = parseQuantitySafe(raw);
  if (parsed.error) return { ok: false, error: parsed.error };
  if (parsed.milli === null) return { ok: false, error: 'required' };
  const unitLabel = displayName({ name: unit.name, nameBn: unit.nameBn }, locale);
  return {
    ok: true,
    milli: parsed.milli,
    display: `${formatQuantity(parsed.milli, locale)} ${unitLabel}`,
  };
}

export function validateEntryReview(input: {
  mode: 'money' | 'goods';
  kind: 'income' | 'expense';
  locale: 'bn' | 'en';
  voucherRequiredAbove: number;
  attachmentCount: number;
  amountRaw: string;
  goods: EntryGoodsDraft;
  selectedUnit: { name: string; nameBn: string | null } | undefined;
}):
  | {
      ok: true;
      amountPoisha: number | null;
      goodsEstimatedPoisha: number | null;
      goodsQtyMilli: number | null;
      goodsConfirmQtyDisplay: string;
    }
  | { ok: false; errorKey: EntryLabelKey; voucherRequired?: boolean } {
  if (input.mode === 'goods') {
    if (trimText(input.goods.description).length < 1) {
      return { ok: false, errorKey: 'goodsErrors.descriptionRequired' };
    }
    if (!input.selectedUnit) {
      return { ok: false, errorKey: 'goodsErrors.unitRequired' };
    }
    const qtyCheck = validateAndFormatGoodsQuantity(input.goods.quantityRaw, input.selectedUnit, input.locale);
    if (!qtyCheck.ok) {
      return { ok: false, errorKey: `quantityErrors.${qtyCheck.error}` };
    }
    let goodsEstimatedPoisha: number | null = null;
    if (input.goods.estimatedRaw.trim() !== '') {
      const estParsed = parseAmountSafe(input.goods.estimatedRaw);
      if (estParsed.error) {
        return { ok: false, errorKey: `amountErrors.${estParsed.error}` };
      }
      goodsEstimatedPoisha = estParsed.poisha;
    }
    return {
      ok: true,
      amountPoisha: null,
      goodsEstimatedPoisha,
      goodsQtyMilli: qtyCheck.milli,
      goodsConfirmQtyDisplay: qtyCheck.display,
    };
  }

  const parsedAmount = parseAmountSafe(input.amountRaw);
  if (parsedAmount.error) {
    return { ok: false, errorKey: `amountErrors.${parsedAmount.error}` };
  }
  if (parsedAmount.poisha === null) {
    return { ok: false, errorKey: 'amountErrors.required' };
  }
  const needsVoucher = input.kind === 'expense' && parsedAmount.poisha >= input.voucherRequiredAbove;
  if (needsVoucher && input.attachmentCount === 0) {
    return { ok: false, errorKey: 'voucherRequiredError', voucherRequired: true };
  }

  return {
    ok: true,
    amountPoisha: parsedAmount.poisha,
    goodsEstimatedPoisha: null,
    goodsQtyMilli: null,
    goodsConfirmQtyDisplay: '',
  };
}

export async function submitEntry(input: {
  mode: 'money' | 'goods';
  kind: 'income' | 'expense';
  options: EntryFormOptions;
  selectedFund: EntryFormOptions['funds'][number];
  selectedHead: EntryFormOptions['heads'][number];
  selectedSubtype: EntryFormOptions['subtypes'][number] | undefined;
  selectedMethod: EntryFormOptions['paymentMethods'][number] | undefined;
  selectedUnit: EntryFormOptions['goodsUnits'][number] | undefined;
  amountPoisha: number | null;
  goods: EntryGoodsDraft;
  goodsQtyMilli: number | null;
  goodsEstimatedPoisha: number | null;
  entryDate: string;
  selectedDonor: DonorDto | null;
  payerName: string;
  memo: string;
  slipNumber: string;
  paperSlip?: { canonical: string; bookNumber: string } | null;
  attachments: UploadedAttachment[];
  idempotencyKey: string;
}): Promise<{ ok: true; receipt: EntryReceiptSummary } | { ok: false; code: LedgerErrorCode }> {
  const { options, selectedFund, selectedHead, selectedSubtype } = input;
  const paperSlipDisplay = input.paperSlip
    ? formatPaperSlipDisplay(input.paperSlip.canonical, input.paperSlip.bookNumber, options.locale)
    : null;
  const fundLabel = displayName({ name: selectedFund.name, nameBn: selectedFund.nameBn }, options.locale);
  const headLabel = displayName({ name: selectedHead.name, nameBn: selectedHead.nameBn }, options.locale);
  const subtypeLabel = selectedSubtype
    ? displayName({ name: selectedSubtype.name, nameBn: selectedSubtype.nameBn }, options.locale)
    : null;

  if (input.mode === 'goods') {
    if (input.goodsQtyMilli === null || !input.selectedUnit) {
      return { ok: false, code: 'INVALID_INPUT' };
    }
    const trimmedLoc = trimText(input.goods.location);
    const res = await receiveGoodsAction(options.slug, {
      fundId: selectedFund.id,
      headId: selectedHead.id,
      subtypeId: selectedSubtype?.id ?? null,
      description: trimText(input.goods.description),
      unitId: input.selectedUnit.id,
      quantityMilli: input.goodsQtyMilli,
      estimatedValue: input.goodsEstimatedPoisha,
      location: trimmedLoc.length > 0 ? trimmedLoc : null,
      donorId: input.selectedDonor?.id ?? null,
      payerName: input.selectedDonor ? null : trimText(input.payerName) || null,
      entryDate: options.isCollector ? options.today : input.entryDate,
      memo: trimText(input.memo) || null,
      slipNumber: trimText(input.slipNumber) || null,
      attachments: input.attachments,
      idempotencyKey: input.idempotencyKey,
    });
    if (!res.ok) return { ok: false, code: res.code };

    const payerSummary = input.selectedDonor
      ? `${displayName({ name: input.selectedDonor.name, nameBn: input.selectedDonor.nameBn }, options.locale)} (${input.selectedDonor.donorCode})`
      : res.data.entry.payerName;
    const unitLabel = displayName({ name: res.data.unit.name, nameBn: res.data.unit.nameBn }, options.locale);
    const qtyDisplay = `${formatQuantity(res.data.item.quantityMilli, options.locale)} ${unitLabel}`;

    return {
      ok: true,
      receipt: {
        slug: options.slug,
        locale: options.locale,
        type: 'goods_receipt',
        amount: res.data.entry.amount,
        entryId: res.data.entry.id,
        receiptId: res.data.receipt.id,
        receiptNo: res.data.receipt.receiptNo,
        entryDate: res.data.entry.entryDate,
        fundLabel,
        headLabel,
        subtypeLabel,
        methodLabel: null,
        payerName: payerSummary,
        paperSlipDisplay: res.data.entry.slipNumber ? paperSlipDisplay : null,
        replay: res.data.replay,
        goods: {
          description: res.data.item.description,
          quantityDisplay: qtyDisplay,
          isValued: res.data.item.estimatedValue !== null && res.data.item.estimatedValue > 0,
          location: res.data.item.location,
        },
      },
    };
  }

  if (input.amountPoisha === null || !input.selectedMethod) {
    return { ok: false, code: 'INVALID_INPUT' };
  }

  const payload =
    input.kind === 'income'
      ? {
          type: 'income' as const,
          fundId: selectedFund.id,
          headId: selectedHead.id,
          subtypeId: selectedSubtype?.id ?? null,
          paymentMethodId: input.selectedMethod.id,
          amount: input.amountPoisha,
          entryDate: options.isCollector ? options.today : input.entryDate,
          donorId: input.selectedDonor?.id ?? null,
          payerName: input.selectedDonor ? null : input.payerName.trim() || null,
          memo: input.memo.trim() || null,
          slipNumber: trimText(input.slipNumber) || null,
          attachments: input.attachments,
          idempotencyKey: input.idempotencyKey,
        }
      : {
          type: 'expense' as const,
          fundId: selectedFund.id,
          headId: selectedHead.id,
          subtypeId: selectedSubtype?.id ?? null,
          paymentMethodId: input.selectedMethod.id,
          amount: input.amountPoisha,
          entryDate: options.isCollector ? options.today : input.entryDate,
          memo: input.memo.trim() || null,
          attachments: input.attachments,
          idempotencyKey: input.idempotencyKey,
        };

  const res = await postEntryAction(options.slug, payload);
  if (!res.ok) return { ok: false, code: res.code };

  const payerSummary =
    input.kind === 'income'
      ? input.selectedDonor
        ? `${displayName({ name: input.selectedDonor.name, nameBn: input.selectedDonor.nameBn }, options.locale)} (${input.selectedDonor.donorCode})`
        : res.data.entry.payerName
      : null;

  return {
    ok: true,
    receipt: {
      slug: options.slug,
      locale: options.locale,
      type: input.kind,
      amount: res.data.entry.amount,
      entryId: res.data.entry.id,
      receiptId: res.data.receipt?.id ?? null,
      receiptNo: res.data.receipt?.receiptNo ?? null,
      entryDate: res.data.entry.entryDate,
      fundLabel,
      headLabel,
      subtypeLabel,
      methodLabel: input.selectedMethod.label,
      payerName: payerSummary,
      paperSlipDisplay: res.data.entry.slipNumber ? paperSlipDisplay : null,
      replay: res.data.replay,
    },
  };
}
