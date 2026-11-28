import { z } from 'zod';

export const tenantStatusSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  expected: z.enum(['active', 'suspended']),
});
