import { z } from 'zod';

export const SHARE_CHANNELS = [
  'whatsapp_link',
  'web_share_file',
  'file_download_fallback',
  'bulk_checklist_step',
] as const;

export const SHARE_TEMPLATE_KEYS = [
  'receipt',
  'receipt_donor',
  'pledge_reminder',
  'general_notice',
  'custom',
] as const;

/**
 * Validation schema for auditing a WhatsApp share event.
 * `.strict()` rejects any unexpected keys so message bodies, share tokens, PINs, or passwords
 * can never be sent or persisted into the audit log.
 */
export const recordShareAuditSchema = z
  .object({
    channel: z.enum(SHARE_CHANNELS),
    receiptId: z.string().trim().min(1).max(64).optional(),
    recipientCount: z.number().int().min(1).max(500),
    templateKey: z.enum(SHARE_TEMPLATE_KEYS).optional(),
    hasFile: z.boolean().optional(),
  })
  .strict();

export type RecordShareAuditInput = z.infer<typeof recordShareAuditSchema>;
