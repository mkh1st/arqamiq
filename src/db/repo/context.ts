import { and, eq, or } from 'drizzle-orm';
import { resolveTenantModules } from '@/server/tenants/presets';
import * as schema from '../schema';
import type { Db } from '../write';
import type { Ctx, CtxUser, RolePermissionOverride, RolePermissionOverrides } from './types';

// Same shape the app uses for tenant slugs in URLs: 1-64 chars, lower-case letters, digits and inner hyphens.
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Turns "this signed-in user asked for /t/<slug>" into a context, or null.
 *
 * null is the ONLY failure answer: unknown slug, someone else's tenant, a pending/disabled membership,
 * a deactivated user and a Super Admin who is not a member all look identical to the caller, so the
 * response (404) cannot reveal whether a tenant exists. One single query, so timing is the same too.
 *
 * Authorisation comes from the memberships table only. sessions.active_tenant_id is deliberately never
 * read: it is a "last used" hint for the UI and can be forged or stale.
 */
export async function resolveCtx(db: Db, user: CtxUser, slug: string): Promise<Ctx | null> {
  if (!SLUG.test(slug)) return null;

  const [row] = await db
    .select({
      tenant: {
        id: schema.tenants.id,
        slug: schema.tenants.slug,
        name: schema.tenants.name,
        nameBn: schema.tenants.nameBn,
        type: schema.tenants.type,
        status: schema.tenants.status,
        receiptPrefix: schema.tenants.receiptPrefix,
        defaultLocale: schema.tenants.defaultLocale,
        settings: schema.tenants.settings,
      },
      membership: { id: schema.memberships.id, role: schema.memberships.role },
    })
    .from(schema.memberships)
    .innerJoin(schema.tenants, eq(schema.tenants.id, schema.memberships.tenantId))
    .leftJoin(schema.tenantSlugAliases, and(
      eq(schema.tenantSlugAliases.tenantId, schema.tenants.id),
      eq(schema.tenantSlugAliases.slug, slug),
    ))
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(
      and(
        or(eq(schema.tenants.slug, slug), eq(schema.tenantSlugAliases.slug, slug)),
        eq(schema.memberships.userId, user.id),
        eq(schema.memberships.status, 'active'),
        eq(schema.users.isActive, true),
      ),
    )
    .limit(1);
  if (!row) return null;

  let rolePermissions: RolePermissionOverrides | undefined;
  if (row.membership.role !== 'inst_admin') {
    const overrideRows = await db
      .select({
        capability: schema.rolePermissions.capability,
        allowed: schema.rolePermissions.allowed,
        unconditional: schema.rolePermissions.unconditional,
      })
      .from(schema.rolePermissions)
      .where(
        and(
          eq(schema.rolePermissions.tenantId, row.tenant.id),
          eq(schema.rolePermissions.role, row.membership.role),
        ),
      );
    const map: Record<string, RolePermissionOverride> = Object.create(null);
    for (const r of overrideRows) {
      map[r.capability] = Object.freeze({ allowed: Boolean(r.allowed), unconditional: Boolean(r.unconditional) });
    }
    rolePermissions = Object.freeze(map);
  }

  const { settings, ...tenantFields } = row.tenant;
  const u = Object.freeze({ ...user });
  return Object.freeze({
    user: u,
    actor: u,
    tenant: Object.freeze({ ...tenantFields, modules: Object.freeze(resolveTenantModules(settings)) }),
    membership: Object.freeze({ id: row.membership.id, role: row.membership.role, status: 'active' as const }),
    role: row.membership.role,
    ...(rolePermissions ? { rolePermissions } : {}),
    impersonation: null,
    writable: row.tenant.status === 'active',
  });
}
