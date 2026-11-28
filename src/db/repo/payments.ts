import { and, asc, eq, type InferSelectModel } from 'drizzle-orm';
import { isSyntheticEmail } from '@/lib/mobile';
import { resolveTenantModules } from '@/server/tenants/presets';
import * as s from '../schema';
import type { Db } from '../write';
import { createTenantDb, type TenantDbDeps, type TenantWriter } from './tenant-db';
import { TenantError, type Ctx, type CtxUser } from './types';

export type PaymentIntentRow = InferSelectModel<typeof s.paymentIntents>;
export type PaymentMethodRow = InferSelectModel<typeof s.paymentMethods>;

export interface BkashIntentLookup {
  intentId?: string;
  paymentID?: string;
}

export interface FoundBkashIntent {
  intent: PaymentIntentRow;
  paymentMethod: PaymentMethodRow;
  tenantStatus: 'active' | 'suspended';
}

/**
 * Looks up a bKash `payment_intents` row by internal `intentId` or provider `paymentID`
 * alongside its `payment_methods` row and tenant status. Used by server-side webhook/callback
 * confirmation before acquiring the write lock.
 */
export async function findBkashIntentForConfirm(
  db: Db,
  lookup: BkashIntentLookup,
): Promise<FoundBkashIntent | null> {
  const cond = lookup.intentId
    ? and(eq(s.paymentIntents.id, lookup.intentId), eq(s.paymentIntents.provider, 'bkash'))
    : lookup.paymentID
      ? and(eq(s.paymentIntents.provider, 'bkash'), eq(s.paymentIntents.providerRef, lookup.paymentID))
      : null;
  if (!cond) return null;

  const [row] = await db
    .select({
      intent: s.paymentIntents,
      paymentMethod: s.paymentMethods,
      tenantStatus: s.tenants.status,
    })
    .from(s.paymentIntents)
    .innerJoin(
      s.paymentMethods,
      and(
        eq(s.paymentMethods.id, s.paymentIntents.paymentMethodId),
        eq(s.paymentMethods.tenantId, s.paymentIntents.tenantId),
      ),
    )
    .innerJoin(s.tenants, eq(s.tenants.id, s.paymentIntents.tenantId))
    .where(cond)
    .limit(1);

  return row ?? null;
}

/**
 * Resolves a frozen `inst_admin` system context for a tenant so verified payment webhooks
 * (which have no browser session) can post entries and audit logs inside `tdb.write()`.
 */
export async function resolveTenantSystemCtx(db: Db, tenantId: string): Promise<Ctx | null> {
  const [row] = await db
    .select({
      tenant: {
        id: s.tenants.id,
        slug: s.tenants.slug,
        name: s.tenants.name,
        nameBn: s.tenants.nameBn,
        type: s.tenants.type,
        status: s.tenants.status,
        receiptPrefix: s.tenants.receiptPrefix,
        defaultLocale: s.tenants.defaultLocale,
        settings: s.tenants.settings,
      },
      membership: { id: s.memberships.id, role: s.memberships.role },
      user: {
        id: s.users.id,
        name: s.users.name,
        mobile: s.users.mobile,
        email: s.users.email,
        locale: s.users.locale,
      },
    })
    .from(s.tenants)
    .innerJoin(
      s.memberships,
      and(
        eq(s.memberships.tenantId, s.tenants.id),
        eq(s.memberships.role, 'inst_admin'),
        eq(s.memberships.status, 'active'),
      ),
    )
    .innerJoin(
      s.users,
      and(eq(s.users.id, s.memberships.userId), eq(s.users.isActive, true)),
    )
    .where(eq(s.tenants.id, tenantId))
    .orderBy(asc(s.memberships.createdAt), asc(s.memberships.id))
    .limit(1);

  if (!row) return null;

  const { settings, ...tenantFields } = row.tenant;
  const user: CtxUser = Object.freeze({
    id: row.user.id,
    name: row.user.name,
    mobile: row.user.mobile,
    email: isSyntheticEmail(row.user.email) ? null : row.user.email,
    locale: row.user.locale,
  });

  return Object.freeze({
    user,
    actor: user,
    tenant: Object.freeze({
      ...tenantFields,
      modules: Object.freeze(resolveTenantModules(settings)),
    }),
    membership: Object.freeze({
      id: row.membership.id,
      role: row.membership.role,
      status: 'active' as const,
    }),
    role: row.membership.role,
    impersonation: null,
    writable: row.tenant.status === 'active',
  });
}

/**
 * Runs a ledger-writer transaction under a resolved `inst_admin` system context for `tenantId`.
 * Ensures `withWrite()` pragmas, tenant scoping, and suspension checks are enforced.
 */
export async function runSystemTenantLedgerWrite<R>(
  deps: TenantDbDeps,
  tenantId: string,
  fn: (w: TenantWriter, sysCtx: Ctx) => Promise<R>,
): Promise<R> {
  const sysCtx = await resolveTenantSystemCtx(deps.db, tenantId);
  if (!sysCtx) throw new TenantError('NOT_FOUND');
  if (!sysCtx.writable) throw new TenantError('TENANT_SUSPENDED');
  const tdb = createTenantDb(sysCtx, deps, { ledgerWriter: true });
  return tdb.write((w) => fn(w, sysCtx));
}
