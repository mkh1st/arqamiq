import { z } from 'zod';
import { isSyntheticEmail, normalizeBdMobile } from '@/lib/mobile';
import { trimText } from '@/lib/text';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DONOR_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,23}$/;

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const requiredName = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 120, 'tooLong');

const optionalText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const t = trimText(v);
      return t.length === 0 ? null : t;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

const optionalBdMobile = z
  .string()
  .nullish()
  .transform((raw, ctx): string | null => {
    if (raw === null || raw === undefined) return null;
    const t = trimText(raw);
    if (t.length === 0) return null;
    const normalized = normalizeBdMobile(t);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'invalidMobile' });
      return null;
    }
    return normalized;
  });

const optionalEmail = z
  .string()
  .nullish()
  .transform((raw, ctx): string | null => {
    if (raw === null || raw === undefined) return null;
    const t = trimText(raw).toLowerCase();
    if (t.length === 0) return null;
    if (t.length > 254 || !EMAIL_RE.test(t) || isSyntheticEmail(t)) {
      ctx.addIssue({ code: 'custom', message: 'invalidEmail' });
      return null;
    }
    return t;
  });

const optionalDonorCode = z
  .string()
  .nullish()
  .transform((raw, ctx): string | null => {
    if (raw === null || raw === undefined) return null;
    const t = trimText(raw).toUpperCase();
    if (t.length === 0) return null;
    if (!DONOR_CODE_RE.test(t)) {
      ctx.addIssue({ code: 'custom', message: 'invalidCode' });
      return null;
    }
    return t;
  });

export const listDonorsQuerySchema = z
  .object({
    query: z
      .string()
      .transform(trimText)
      .refine((v) => v.length <= 100, 'tooLong')
      .optional()
      .default(''),
    includeInactive: z.boolean().optional().default(false),
    limit: z.number().int().min(1).max(200).optional().default(100),
  })
  .optional()
  .default({ query: '', includeInactive: false, limit: 100 });

export const createDonorSchema = z.object({
  name: requiredName,
  nameBn: optionalText(120),
  mobile: optionalBdMobile,
  email: optionalEmail,
  address: optionalText(300),
  notes: optionalText(500),
  donorCode: optionalDonorCode,
  issuePin: z.boolean().optional().default(false),
});

export const updateDonorSchema = z.object({
  id: requiredId,
  name: requiredName,
  nameBn: optionalText(120),
  mobile: optionalBdMobile,
  email: optionalEmail,
  address: optionalText(300),
  notes: optionalText(500),
});

export const toggleDonorActiveSchema = z.object({
  id: requiredId,
  isActive: z.boolean(),
});

export const resetDonorPinSchema = z.object({
  id: requiredId,
});

export type ListDonorsQueryInput = z.infer<typeof listDonorsQuerySchema>;
export type CreateDonorInput = z.infer<typeof createDonorSchema>;
export type UpdateDonorInput = z.infer<typeof updateDonorSchema>;
export type ToggleDonorActiveInput = z.infer<typeof toggleDonorActiveSchema>;
export type ResetDonorPinInput = z.infer<typeof resetDonorPinSchema>;
