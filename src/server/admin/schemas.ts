import { z } from 'zod';
import { trimText } from '@/lib/text';

export const tenantStatusSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  expected: z.enum(['active', 'suspended']),
});

export const resetInstAdminPasswordSchema = z.object({
  tenantId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  targetUserId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  reason: z.string().transform(trimText).pipe(z.string().min(10).max(500)),
  password: z.string().min(1).max(128),
});

export const platformSettingsSchema = z.object({
  apkDownloadUrl: z
    .string()
    .transform(trimText)
    .refine((v) => v.length <= 1000, 'tooLong')
    .refine((v) => {
      if (!v) return true;
      try {
        return new URL(v).protocol === 'https:';
      } catch {
        return false;
      }
    }, 'invalidUrl')
    .transform((v) => v || null),
  inviteMessageBn: z
    .string()
    .transform(trimText)
    .refine((v) => v.length <= 1000, 'tooLong')
    .transform((v) => v || null),
  inviteMessageEn: z
    .string()
    .transform(trimText)
    .refine((v) => v.length <= 1000, 'tooLong')
    .transform((v) => v || null),
});
