import { and, eq } from 'drizzle-orm';
import { INSTITUTION_PRESETS, type InstitutionType, type SeedHeadSpec } from '../server/tenants/presets';
import * as s from './schema';
import type { Db } from './write';

/**
 * Default funds and heads for the madrasah preset (preserved as SEED_FUNDS / SEED_HEADS for compatibility).
 * Ledger accounts are NOT seeded: postEntry provisions them on first use.
 */
export const SEED_FUNDS = INSTITUTION_PRESETS.madrasah.funds;

export const SYSTEM_HEADS: readonly SeedHeadSpec[] = [
  { kind: 'income', code: 'GOODS_GAIN', name: 'Gain on goods sold', nameBn: 'পণ্য বিক্রয়ে লাভ', isSystem: true },
  { kind: 'expense', code: 'GOODS_LOSS', name: 'Loss on goods sold', nameBn: 'পণ্য বিক্রয়ে ক্ষতি', isSystem: true },
  { kind: 'expense', code: 'GOODS_DIST', name: 'Goods distributed', nameBn: 'পণ্য বিতরণ', isSystem: true },
  { kind: 'expense', code: 'GATEWAY_FEE', name: 'Payment gateway fee', nameBn: 'গেটওয়ে ফি', isSystem: true },
];

export const SEED_HEADS: readonly SeedHeadSpec[] = [...INSTITUTION_PRESETS.madrasah.heads, ...SYSTEM_HEADS];

/**
 * Seeds one tenant inside the caller's transaction according to its institution preset (defaults to 'madrasah').
 * Idempotent: every insert is ON CONFLICT DO NOTHING on the natural key, so running it twice (or on a tenant
 * that was partly seeded by an older version) changes nothing that exists and only adds what is missing.
 * Never overwrites a name an admin has edited.
 */
export async function seedTenant(tx: Db, tenantId: string, type: InstitutionType = 'madrasah'): Promise<void> {
  const preset = INSTITUTION_PRESETS[type] ?? INSTITUTION_PRESETS.madrasah;

  await tx
    .insert(s.funds)
    .values(preset.funds.map((f, i) => ({ tenantId, ...f, isSystem: true, sortOrder: i })))
    .onConflictDoNothing();

  // payment_methods has no natural unique key, so "exactly one cash box" is checked here (writers are serialised by withWrite)
  const [cash] = await tx
    .select({ id: s.paymentMethods.id })
    .from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.tenantId, tenantId), eq(s.paymentMethods.type, 'cash')))
    .limit(1);
  if (!cash) await tx.insert(s.paymentMethods).values({ tenantId, type: 'cash', label: 'Cash Box' });

  const headsToSeed = [...preset.heads, ...SYSTEM_HEADS];
  await tx
    .insert(s.heads)
    .values(
      headsToSeed.map((h, i) => ({
        tenantId,
        kind: h.kind,
        code: h.code,
        name: h.name,
        nameBn: h.nameBn,
        isSystem: h.isSystem ?? false,
        scope: 'global' as const,
        sortOrder: i,
      })),
    )
    .onConflictDoNothing();

  const headRows = await tx
    .select({ id: s.heads.id, code: s.heads.code })
    .from(s.heads)
    .where(eq(s.heads.tenantId, tenantId));
  const headId = new Map(headRows.map((h) => [h.code, h.id]));
  const subtypes = headsToSeed.flatMap((h) => {
    const hid = headId.get(h.code);
    if (!hid) return [];
    return (h.subtypes ?? []).map((st, i) => ({
      tenantId,
      headId: hid,
      code: st.code,
      name: st.name,
      nameBn: st.nameBn,
      sortOrder: i,
    }));
  });
  if (subtypes.length) await tx.insert(s.headSubtypes).values(subtypes).onConflictDoNothing();
}
