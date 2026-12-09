import { eq } from 'drizzle-orm';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { normalizeWhatsappPhone } from '@/lib/whatsapp';
import { requireHasCapability } from '@/server/auth/rbac';

export interface ShareRecipientDto {
  id: string;
  kind: 'donor' | 'member';
  name: string;
  phone: string | null;
  whatsappPhone: string | null;
  code: string | null;
}

/**
 * Loads active donors belonging strictly to `ctx.tenant.id` via `tenantDb(ctx)`.
 * Projects only safe contact metadata (`id`, `name`, `phone`, `whatsappPhone`, `code`);
 * never returns `pinHash`, `notes`, emails, or cross-tenant rows.
 */
export async function listShareRecipients(ctx: Ctx, deps: TenantDbDeps): Promise<ShareRecipientDto[]> {
  requireHasCapability(ctx, 'receipt.share');
  const tdb = createTenantDb(ctx, deps);
  const donorRows = await tdb.select(tables.donors, eq(tables.donors.isActive, true));

  return donorRows
    .map((d) => ({
      id: d.id,
      kind: 'donor' as const,
      name: d.name,
      phone: d.mobile ?? null,
      whatsappPhone: normalizeWhatsappPhone(d.mobile),
      code: d.donorCode,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
