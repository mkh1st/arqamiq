import { z } from 'zod';
import { isEntryDate } from '@/lib/date';
import { MAX_POISHA, MoneyError, toPoisha } from '@/lib/money';

/**
 * Pure Zod schemas for ledger posting. Imports only client-safe modules so entry forms
 * can share the exact same validation without pulling server/db code into client bundles.
 *
 * The whitespace strip range mirrors `src/db/ws.ts` (`WS_SQL`) code point for code point
 * (verified by `errors.test.ts`).
 */
const WS_EDGE = /^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/g;

export function trimText(s: string): string {
  return s.replace(WS_EDGE, '');
}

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
