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
