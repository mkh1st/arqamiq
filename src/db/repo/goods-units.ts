import { and, eq, isNull, or } from 'drizzle-orm';
import * as s from '../schema';
import type { Db } from '../write';
import type { TenantDbDeps } from './tenant-db';
import { TenantError, type Ctx } from './types';

export type GoodsUnitRow = typeof s.goodsUnits.$inferSelect;

export const SYSTEM_GOODS_UNITS = [
  { code: 'kg', name: 'Kilogram', nameBn: 'কেজি' },
  { code: 'mon', name: 'Maund (Mon)', nameBn: 'মণ' },
  { code: 'bosta', name: 'Sack (Bosta)', nameBn: 'বস্তা' },
  { code: 'piece', name: 'Piece', nameBn: 'পিস' },
  { code: 'head', name: 'Head (Livestock)', nameBn: 'টি (পশু)' },
  { code: 'katha', name: 'Katha (Land)', nameBn: 'কাঠা' },
  { code: 'decimal', name: 'Decimal (Land)', nameBn: 'শতাংশ' },
  { code: 'litre', name: 'Litre', nameBn: 'লিটার' },
] as const;

const SYSTEM_ORDER = new Map<string, number>(SYSTEM_GOODS_UNITS.map((u, idx) => [u.code, idx]));

/**
 * Idempotently seeds the 8 global system goods units (`tenant_id = NULL`).
 * Uses deterministic primary keys + `onConflictDoNothing()` so SQLite's NULL-distinct
 * unique index `(tenant_id, code)` never creates duplicates under concurrent calls.
 */
export async function ensureSystemGoodsUnits(db: Db): Promise<void> {
  const existing = await db
    .select({ code: s.goodsUnits.code })
    .from(s.goodsUnits)
    .where(isNull(s.goodsUnits.tenantId));
  const present = new Set(existing.map((r) => r.code));
  const missing = SYSTEM_GOODS_UNITS.filter((u) => !present.has(u.code));
  if (missing.length === 0) return;

  await db
    .insert(s.goodsUnits)
    .values(
      missing.map((u) => ({
        id: `sys-unit-${u.code}`,
        tenantId: null,
        code: u.code,
        name: u.name,
        nameBn: u.nameBn,
      })),
    )
    .onConflictDoNothing();
}

/**
 * Lists goods units visible to `ctx.tenant.id`: global system units (`tenant_id IS NULL`)
 * plus custom units belonging ONLY to this tenant. Never returns another tenant's units.
 */
export async function listGoodsUnits(ctx: Ctx, deps: Pick<TenantDbDeps, 'db'>): Promise<GoodsUnitRow[]> {
  const rows = await deps.db
    .select()
    .from(s.goodsUnits)
    .where(or(isNull(s.goodsUnits.tenantId), eq(s.goodsUnits.tenantId, ctx.tenant.id)));

  return [...rows].sort((a, b) => {
    const aSys = a.tenantId === null ? (SYSTEM_ORDER.get(a.code) ?? 999) : 1000;
    const bSys = b.tenantId === null ? (SYSTEM_ORDER.get(b.code) ?? 999) : 1000;
    return aSys - bSys || a.name.localeCompare(b.name);
  });
}

/** Fetches a goods unit only if global (`tenant_id IS NULL`) or owned by `tenantId`, else throws `NOT_FOUND`. */
export async function requireGoodsUnitInTx(d: Db, tenantId: string, unitId: string): Promise<GoodsUnitRow> {
  const [unit] = await d
    .select()
    .from(s.goodsUnits)
    .where(and(eq(s.goodsUnits.id, unitId), or(isNull(s.goodsUnits.tenantId), eq(s.goodsUnits.tenantId, tenantId))))
    .limit(1);
  if (!unit) throw new TenantError('NOT_FOUND');
  return unit;
}

/** Tenant-scoped goods unit lookup; throws `TenantError('NOT_FOUND')` for other tenants' custom units. */
export async function requireGoodsUnit(
  ctx: Ctx,
  deps: Pick<TenantDbDeps, 'db'>,
  unitId: string,
): Promise<GoodsUnitRow> {
  return requireGoodsUnitInTx(deps.db, ctx.tenant.id, unitId);
}
