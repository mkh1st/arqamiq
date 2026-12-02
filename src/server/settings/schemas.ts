import { z } from 'zod';
import { trimText } from '@/lib/text';

export { trimText };

export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,23}$/;

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const codeSchema = z
  .string()
  .transform((v) => trimText(v).toUpperCase())
  .refine((v) => v.length >= 2, 'codeTooShort')
  .refine((v) => v.length <= 24, 'codeTooLong')
  .refine((v) => CODE_PATTERN.test(v), 'invalidCode');

const requiredNameSchema = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 80, 'tooLong');

const optionalNullableText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const t = trimText(v);
      return t.length === 0 ? null : t;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

const sortOrderSchema = z.number().int().min(0).max(9999).default(100);

export const toggleActiveSchema = z.object({
  id: requiredId,
  isActive: z.boolean(),
});

export const createFundSchema = z.object({
  code: codeSchema,
  name: requiredNameSchema,
  nameBn: optionalNullableText(80),
  isRestricted: z.boolean().default(false),
  sortOrder: sortOrderSchema,
});

export const updateFundSchema = z.object({
  id: requiredId,
  name: requiredNameSchema,
  nameBn: optionalNullableText(80),
  isRestricted: z.boolean(),
  sortOrder: sortOrderSchema.optional(),
});

export const createHeadSchema = z
  .object({
    kind: z.enum(['income', 'expense']),
    code: codeSchema,
    name: requiredNameSchema,
    nameBn: optionalNullableText(80),
    scope: z.enum(['global', 'fund']).default('global'),
    fundIds: z.array(requiredId).max(100).default([]),
    sortOrder: sortOrderSchema,
  })
  .superRefine((val, ctx) => {
    if (val.scope === 'fund' && val.fundIds.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['fundIds'], message: 'fundScopeRequired' });
    }
  });

export const updateHeadSchema = z
  .object({
    id: requiredId,
    name: requiredNameSchema,
    nameBn: optionalNullableText(80),
    scope: z.enum(['global', 'fund']),
    fundIds: z.array(requiredId).max(100).default([]),
    sortOrder: sortOrderSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.scope === 'fund' && val.fundIds.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['fundIds'], message: 'fundScopeRequired' });
    }
  });

export const createSubtypeSchema = z.object({
  headId: requiredId,
  code: codeSchema,
  name: requiredNameSchema,
  nameBn: optionalNullableText(80),
  sortOrder: sortOrderSchema,
});

export const updateSubtypeSchema = z.object({
  id: requiredId,
  name: requiredNameSchema,
  nameBn: optionalNullableText(80),
  sortOrder: sortOrderSchema.optional(),
});

export const PAYMENT_METHOD_TYPE_LIST = ['cash', 'bank', 'bkash', 'nagad', 'bangla_qr'] as const;

const merchantField = z.string().trim().min(1).max(512);
const bkashMerchantSchema = z.object({
  appKey: merchantField,
  appSecret: merchantField,
  username: merchantField,
  password: merchantField,
  webhookSecret: merchantField.optional(),
  sandbox: z.boolean().default(true),
});

export const createPaymentMethodSchema = z.object({
  type: z.enum(PAYMENT_METHOD_TYPE_LIST),
  label: requiredNameSchema,
  accountNumber: optionalNullableText(40),
  bkashMerchant: bkashMerchantSchema.optional(),
  bkashCheckoutEnabled: z.boolean().optional(),
  donorTransferEnabled: z.boolean().optional(),
});

export const updatePaymentMethodSchema = z.object({
  id: requiredId,
  label: requiredNameSchema,
  accountNumber: optionalNullableText(40),
  bkashMerchant: bkashMerchantSchema.optional(),
  bkashCheckoutEnabled: z.boolean().optional(),
  donorTransferEnabled: z.boolean().optional(),
});

export type CreateFundInput = z.infer<typeof createFundSchema>;
export type UpdateFundInput = z.infer<typeof updateFundSchema>;
export type ToggleActiveInput = z.infer<typeof toggleActiveSchema>;
export type CreateHeadInput = z.infer<typeof createHeadSchema>;
export type UpdateHeadInput = z.infer<typeof updateHeadSchema>;
export type CreateSubtypeInput = z.infer<typeof createSubtypeSchema>;
export type UpdateSubtypeInput = z.infer<typeof updateSubtypeSchema>;
export type CreatePaymentMethodInput = z.infer<typeof createPaymentMethodSchema>;
export type UpdatePaymentMethodInput = z.infer<typeof updatePaymentMethodSchema>;
