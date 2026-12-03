import { z } from 'zod';
import { ALLOWED_ATTACHMENT_MIMES, idempotencyKeySchema } from '@/server/ledger/schemas';

export const MAX_ATTACHMENT_BYTES = 512_000; // 500 KB DB CHECK

export const ATTACHMENT_ENTITY_TYPES = [
  'journal_entry',
  'inventory_item',
  'interfund_transfer',
  'tenant',
  'feedback',
] as const;

export const presignRequestSchema = z.object({
  mime: z.enum(ALLOWED_ATTACHMENT_MIMES),
  sizeBytes: z.number().int().min(1, 'invalid').max(MAX_ATTACHMENT_BYTES, 'tooLarge'),
  entryKey: idempotencyKeySchema.optional(),
  expenseEntryKey: idempotencyKeySchema.optional(),
});

export const presignRouteBodySchema = presignRequestSchema.extend({
  slug: z.string().trim().min(1, 'required').max(64, 'tooLong'),
});

export const saveAttachmentSchema = z.object({
  entityType: z.enum(ATTACHMENT_ENTITY_TYPES),
  entityId: z.string().trim().min(1, 'required').max(64, 'tooLong'),
  r2Key: z.string().min(1, 'required').max(300, 'tooLong'),
  mime: z.enum(ALLOWED_ATTACHMENT_MIMES),
  sizeBytes: z.number().int().min(1, 'invalid').max(MAX_ATTACHMENT_BYTES, 'tooLarge'),
  width: z.number().int().min(1).max(20_000).nullable().optional().default(null),
  height: z.number().int().min(1).max(20_000).nullable().optional().default(null),
});

export const getAttachmentUrlSchema = z.object({
  attachmentId: z.string().trim().min(1, 'required').max(64, 'tooLong'),
});
