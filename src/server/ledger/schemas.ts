import { z } from 'zod';
import { isEntryDate } from '@/lib/date';
import { MAX_MILLI_UNITS, QuantityError, toMilliUnits } from '@/lib/goods';
import { MAX_POISHA, MoneyError, toPoisha } from '@/lib/money';
import { trimText } from '@/lib/text';

export { trimText };

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const optionalNullableText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const trimmed = trimText(v);
      return trimmed.length === 0 ? null : trimmed;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

export const poishaAmountSchema = z.number().int().min(1, 'mustBePositive').max(MAX_POISHA, 'tooLarge');

export const takaAmountSchema = z.string().transform((raw, ctx): number => {
  try {
    const poisha = toPoisha(raw);
    if (poisha < 1) {
      ctx.addIssue({ code: 'custom', message: 'mustBePositive' });
      return 0;
    }
    return poisha;
  } catch (e) {
    if (e instanceof MoneyError) {
      const msgMap = {
        EMPTY: 'required',
        TOO_MANY_DECIMALS: 'tooManyDecimals',
        TOO_LARGE: 'tooLarge',
        INVALID: 'invalid',
        NOT_INTEGER: 'invalid',
      } as const;
      ctx.addIssue({ code: 'custom', message: msgMap[e.code] });
    } else {
      ctx.addIssue({ code: 'custom', message: 'invalid' });
    }
    return 0;
  }
});

/** Parse a user-typed Taka string (Bangla or ASCII digits) into positive integer poisha. */
export function parseTakaAmount(input: string): number {
  const poisha = toPoisha(input);
  if (poisha < 1) throw new MoneyError('INVALID', 'amount must be positive');
  return poisha;
}

export const ALLOWED_ATTACHMENT_MIMES = ['image/webp', 'image/jpeg', 'image/png', 'application/pdf'] as const;

export const attachmentInputSchema = z.object({
  r2Key: z.string().min(1, 'required').max(300, 'tooLong'),
  mime: z.enum(ALLOWED_ATTACHMENT_MIMES),
  sizeBytes: z.number().int().min(1, 'invalid').max(512_000, 'tooLarge'),
  width: z.number().int().min(1).max(20_000).nullable().optional().default(null),
  height: z.number().int().min(1).max(20_000).nullable().optional().default(null),
});

export type AttachmentInput = z.infer<typeof attachmentInputSchema>;

/** Accepts client ULIDs as well as payment-intent keys (`pi:<intentId>`). */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9:_-]{8,128}$/, 'invalid');

export const entryDateSchema = z.string().refine(isEntryDate, 'invalid');

const baseEntryFields = {
  fundId: requiredId,
  headId: requiredId,
  subtypeId: optionalNullableText(64),
  paymentMethodId: requiredId,
  amount: poishaAmountSchema,
  entryDate: entryDateSchema.optional(),
  memo: optionalNullableText(500),
  idempotencyKey: idempotencyKeySchema,
  attachments: z.array(attachmentInputSchema).max(5, 'tooMany').default([]),
};

export const postIncomeSchema = z.object({
  type: z.literal('income'),
  ...baseEntryFields,
  donorId: optionalNullableText(64),
  slipNumber: optionalNullableText(80).optional(),
  payerName: optionalNullableText(120),
});

export const postExpenseSchema = z.object({
  type: z.literal('expense'),
  ...baseEntryFields,
});

export const postEntrySchema = z.discriminatedUnion('type', [postIncomeSchema, postExpenseSchema]);

export type PostIncomeInput = z.infer<typeof postIncomeSchema>;
export type PostExpenseInput = z.infer<typeof postExpenseSchema>;
export type PostEntryInput = z.infer<typeof postEntrySchema>;

export const reverseEntrySchema = z.object({
  entryId: requiredId,
  reason: z
    .string()
    .transform(trimText)
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => v.length <= 500, 'tooLong'),
  idempotencyKey: idempotencyKeySchema,
});

export type ReverseEntryInput = z.infer<typeof reverseEntrySchema>;

export const TRANSACTION_TYPE_FILTERS = ['all', 'income', 'expense', 'reversal'] as const;

export const transactionCursorSchema = z.object({
  entryDate: entryDateSchema,
  createdAtMs: z.number().int(),
  id: requiredId,
});

export const transactionsFilterSchema = z.object({
  search: optionalNullableText(100),
  fundId: optionalNullableText(64),
  headId: optionalNullableText(64),
  type: z.enum(TRANSACTION_TYPE_FILTERS).optional().default('all'),
  dateFrom: entryDateSchema.nullable().optional().default(null),
  dateTo: entryDateSchema.nullable().optional().default(null),
  limit: z.number().int().min(1).max(50).optional().default(20),
  cursor: transactionCursorSchema.nullable().optional().default(null),
});

export type TransactionCursor = z.infer<typeof transactionCursorSchema>;
export type TransactionsFilterInput = z.infer<typeof transactionsFilterSchema>;

export const milliUnitsSchema = z.number().int().min(1, 'mustBePositive').max(MAX_MILLI_UNITS, 'tooLarge');

export const quantityStringSchema = z.string().transform((raw, ctx): number => {
  try {
    const milli = toMilliUnits(raw);
    if (milli < 1) {
      ctx.addIssue({ code: 'custom', message: 'mustBePositive' });
      return 0;
    }
    return milli;
  } catch (e) {
    if (e instanceof QuantityError) {
      const msgMap = {
        EMPTY: 'required',
        TOO_MANY_DECIMALS: 'tooManyDecimals',
        TOO_LARGE: 'tooLarge',
        INVALID: 'invalid',
        NOT_INTEGER: 'invalid',
      } as const;
      ctx.addIssue({ code: 'custom', message: msgMap[e.code] });
    } else {
      ctx.addIssue({ code: 'custom', message: 'invalid' });
    }
    return 0;
  }
});

function checkQuantityPair(
  val: { quantity?: number; quantityMilli?: number },
  ctx: z.RefinementCtx,
): void {
  if (val.quantity === undefined && val.quantityMilli === undefined) {
    ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'required' });
    return;
  }
  if (val.quantity !== undefined && val.quantityMilli !== undefined && val.quantity !== val.quantityMilli) {
    ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'invalid' });
  }
}

export const receiveGoodsSchema = z
  .object({
    fundId: requiredId,
    headId: requiredId,
    subtypeId: optionalNullableText(64),
    description: z
      .string()
      .transform(trimText)
      .refine((v) => v.length >= 1, 'required')
      .refine((v) => v.length <= 200, 'tooLong'),
    unitId: requiredId,
    quantity: quantityStringSchema.optional(),
    quantityMilli: milliUnitsSchema.optional(),
    estimatedValue: z.union([z.null(), poishaAmountSchema]).optional().default(null),
    location: optionalNullableText(200),
    donorId: optionalNullableText(64),
    slipNumber: optionalNullableText(80).optional(),
    payerName: optionalNullableText(120),
    entryDate: entryDateSchema.optional(),
    memo: optionalNullableText(500),
    idempotencyKey: idempotencyKeySchema,
    attachments: z.array(attachmentInputSchema).max(5, 'tooMany').default([]),
  })
  .superRefine(checkQuantityPair)
  .transform(({ quantity, quantityMilli, ...rest }) => ({
    ...rest,
    quantityMilli: (quantityMilli ?? quantity)!,
  }));

export type ReceiveGoodsInput = z.infer<typeof receiveGoodsSchema>;

export const storeGoodsSchema = z.object({
  itemId: requiredId,
  location: z
    .string()
    .transform(trimText)
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => v.length <= 200, 'tooLong'),
  note: optionalNullableText(500),
});

export type StoreGoodsInput = z.infer<typeof storeGoodsSchema>;

export const sellGoodsSchema = z
  .object({
    itemId: requiredId,
    quantity: quantityStringSchema.optional(),
    quantityMilli: milliUnitsSchema.optional(),
    proceeds: poishaAmountSchema,
    paymentMethodId: requiredId,
    entryDate: entryDateSchema.optional(),
    note: optionalNullableText(500),
    idempotencyKey: idempotencyKeySchema,
  })
  .superRefine(checkQuantityPair)
  .transform(({ quantity, quantityMilli, ...rest }) => ({
    ...rest,
    quantityMilli: (quantityMilli ?? quantity)!,
  }));

export type SellGoodsInput = z.infer<typeof sellGoodsSchema>;

export const distributeGoodsSchema = z
  .object({
    itemId: requiredId,
    quantity: quantityStringSchema.optional(),
    quantityMilli: milliUnitsSchema.optional(),
    entryDate: entryDateSchema.optional(),
    note: optionalNullableText(500),
    idempotencyKey: idempotencyKeySchema,
  })
  .superRefine(checkQuantityPair)
  .transform(({ quantity, quantityMilli, ...rest }) => ({
    ...rest,
    quantityMilli: (quantityMilli ?? quantity)!,
  }));

export type DistributeGoodsInput = z.infer<typeof distributeGoodsSchema>;

export const writeOffGoodsSchema = z
  .object({
    itemId: requiredId,
    quantity: quantityStringSchema.optional(),
    quantityMilli: milliUnitsSchema.optional(),
    reason: z
      .string()
      .transform(trimText)
      .refine((v) => v.length >= 5, 'tooShort')
      .refine((v) => v.length <= 500, 'tooLong'),
    entryDate: entryDateSchema.optional(),
    idempotencyKey: idempotencyKeySchema,
  })
  .superRefine(checkQuantityPair)
  .transform(({ quantity, quantityMilli, ...rest }) => ({
    ...rest,
    quantityMilli: (quantityMilli ?? quantity)!,
  }));

export type WriteOffGoodsInput = z.infer<typeof writeOffGoodsSchema>;

const optionalNullableDate = z
  .string()
  .transform((v) => {
    const trimmed = trimText(v);
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine((v) => v === null || isEntryDate(v), 'invalid')
  .nullish()
  .transform((v) => v ?? null);

const baseOpenLoanSchema = z.object({
  fundId: requiredId,
  partyId: requiredId,
  paymentMethodId: requiredId,
  principal: poishaAmountSchema,
  entryDate: entryDateSchema.optional(),
  dueOn: optionalNullableDate,
  note: optionalNullableText(500),
  idempotencyKey: idempotencyKeySchema,
  attachments: z.array(attachmentInputSchema).max(5, 'tooMany').default([]),
});

export const receiveLoanSchema = baseOpenLoanSchema;
export const giveLoanSchema = baseOpenLoanSchema;

export type ReceiveLoanInput = z.infer<typeof receiveLoanSchema>;
export type GiveLoanInput = z.infer<typeof giveLoanSchema>;

const baseLoanPaymentSchema = z.object({
  loanId: requiredId,
  paymentMethodId: requiredId,
  amount: poishaAmountSchema,
  entryDate: entryDateSchema.optional(),
  memo: optionalNullableText(500),
  idempotencyKey: idempotencyKeySchema,
  attachments: z.array(attachmentInputSchema).max(5, 'tooMany').default([]),
});

export const repayLoanSchema = baseLoanPaymentSchema;
export const collectLoanSchema = baseLoanPaymentSchema;

export type RepayLoanInput = z.infer<typeof repayLoanSchema>;
export type CollectLoanInput = z.infer<typeof collectLoanSchema>;
