import { and, eq } from 'drizzle-orm';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { ensureMemberDonorTx, findSlugOwner, insertAuditRow } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { withWrite, type Db } from '@/db/write';
import { ulid } from '@/lib/ulid';
import { hitLimit, limitKey, type Rule } from '@/server/auth/limiter';
import { INSTITUTION_PRESETS, resolveTenantModules, type InstitutionType, type TenantModules } from './presets';
import { customSlug, institutionType, optional, profileFields, RESERVED_SLUGS } from './schemas';

export const CREATE_LIMIT: Rule = { max: 5, windowSec: 60 * 60 }; // institutions per person per hour

/** Slugs that must never be handed out: they read like routes, platform names or system words. */
export { RESERVED_SLUGS } from './schemas';

const inputSchema = z.object({
  ...profileFields,
  type: institutionType,
  slug: optional(customSlug),
  email: optional(z.string().trim().toLowerCase().max(254, 'tooLong').pipe(z.email('invalid'))),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'invalid'),
});

export type InstitutionResult =
  | { ok: true; slug: string; replay: boolean }
  | { ok: false; code: 'INVALID_INPUT'; fieldErrors: Record<string, string[]> }
  | { ok: false; code: 'RATE_LIMITED'; retryAfterSec: number }
  | { ok: false; code: 'SERVER_ERROR' };

const MARKS = new RegExp('\\p{M}', 'gu'); // combining accents left by NFKD (ā -> a + mark)

/** URL slug from a name: ASCII letters and digits only (a Bangla-only name has none and falls back to "inst"). */
export function slugBase(name: string): string {
  const ascii = name
    .normalize('NFKD')
    .replace(MARKS, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return ascii.length < 3 || RESERVED_SLUGS.has(ascii) ? 'inst' : ascii;
}

/** Receipt prefix: initials of the ASCII words (max 4 letters), or "AQ". */
export function receiptPrefixOf(name: string): string {
  const initials = (name.normalize('NFKD').replace(MARKS, '').toUpperCase().match(/[A-Z0-9]+/g) ?? [])
    .map((w) => w[0])
    .join('')
    .slice(0, 4);
  return initials.length >= 2 ? initials : 'AQ';
}

async function freeSlug(tx: Db, base: string): Promise<string> {
  const taken = async (slug: string) =>
    RESERVED_SLUGS.has(slug) || Boolean(await findSlugOwner(tx, slug));
  for (let i = 1; i <= 20; i++) {
    const c = i === 1 ? base : `${base}-${i}`;
    if (!(await taken(c))) return c;
  }
  for (;;) {
    const c = `${base}-${ulid().slice(-6).toLowerCase()}`; // the unique index is the final judge; writers are serialised
    if (!(await taken(c))) return c;
  }
}

export interface InstitutionDeps {
  db: Db;
  client: Client;
  /** Server secret, for the HMAC rate-limit key. */
  secret: string;
}

/**
 * Creates an institution for a signed-in user: tenant + inst_admin membership + default funds, cash box and heads
 * + audit row, all in ONE write transaction (nothing is left half-built, nothing is created twice).
 * `idempotencyKey` is generated once per form mount: a double tap or retry returns the tenant it already made.
 */
export async function createInstitution(
  d: InstitutionDeps,
  user: { id: string },
  input: unknown,
  locale: 'bn' | 'en' = 'bn',
  nowMs: number = Date.now(),
): Promise<InstitutionResult> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: 'INVALID_INPUT', fieldErrors: { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]> };
  const v = parsed.data;

  const hit = await hitLimit(d.db, limitKey(d.secret, 'tenant:create:user', user.id), CREATE_LIMIT, nowMs);
  if (!hit.allowed) return { ok: false, code: 'RATE_LIMITED', retryAfterSec: hit.retryAfterSec };

  try {
    return await withWrite(d.client, async (tx) => {
      // inside the transaction: two simultaneous submits cannot both pass this check
      const mine = await tx.select({ slug: schema.tenants.slug, settings: schema.tenants.settings }).from(schema.tenants).where(eq(schema.tenants.createdBy, user.id));
      const same = mine.find((t) => t.settings?.signupKey === v.idempotencyKey);
      if (same) return { ok: true as const, slug: same.slug, replay: true };

      const id = ulid();
      if (v.slug && await findSlugOwner(tx, v.slug)) {
        return { ok: false as const, code: 'INVALID_INPUT' as const, fieldErrors: { slug: ['taken'] } };
      }
      const slug = v.slug ?? await freeSlug(tx, slugBase(v.name));
      const preset = INSTITUTION_PRESETS[v.type];
      await tx.insert(schema.tenants).values({
        id,
        slug,
        type: v.type,
        name: v.name,
        nameBn: v.nameBn ?? null,
        mobile: v.mobile,
        email: v.email ?? null,
        address: v.address,
        receiptPrefix: receiptPrefixOf(v.name),
        defaultLocale: locale,
        settings: { signupKey: v.idempotencyKey, modules: preset.modules },
        createdBy: user.id,
      });
      await tx.insert(schema.memberships).values({ tenantId: id, userId: user.id, role: 'inst_admin', status: 'active' });
      const [founder] = await tx
        .select({ id: schema.users.id, name: schema.users.name, mobile: schema.users.mobile, email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      if (founder) {
        await ensureMemberDonorTx(tx, {
          tenantId: id,
          user: founder,
          actorUserId: user.id,
          effectiveUserId: user.id,
        });
      }
      await seedTenant(tx, id, v.type);
      await insertAuditRow(tx, {
        tenantId: id,
        actorUserId: user.id,
        effectiveUserId: user.id,
        impersonationSessionId: null,
        action: 'tenant.create',
        entityType: 'tenant',
        entityId: id,
        before: null,
        after: { slug, type: v.type, modules: preset.modules },
        ipAddress: null,
        userAgent: null,
      });
      return { ok: true as const, slug, replay: false };
    });
  } catch (e) {
    console.error({ action: 'tenant.create', userId: user.id, error: e instanceof Error ? e.message : String(e) });
    return { ok: false, code: 'SERVER_ERROR' };
  }
}

export interface MyInstitution {
  hasLogo: boolean;
  slug: string;
  name: string;
  nameBn: string | null;
  role: 'inst_admin' | 'cashier' | 'collector';
  type: InstitutionType;
  modules: TenantModules;
}

/** Institutions this user is an active member of (for the /me page). */
export async function listMyInstitutions(db: Db, userId: string): Promise<MyInstitution[]> {
  const rows = await db
    .select({
      slug: schema.tenants.slug,
      name: schema.tenants.name,
      nameBn: schema.tenants.nameBn,
      logoKey: schema.tenants.logoKey,
      type: schema.tenants.type,
      settings: schema.tenants.settings,
      role: schema.memberships.role,
    })
    .from(schema.memberships)
    .innerJoin(schema.tenants, eq(schema.tenants.id, schema.memberships.tenantId))
    .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.status, 'active')));
  return rows
    .map((r) => ({
      slug: r.slug,
      name: r.name,
      nameBn: r.nameBn,
      hasLogo: Boolean(r.logoKey),
      role: r.role,
      type: r.type,
      modules: resolveTenantModules(r.settings),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Where a signed-in person starts: active Super Admin -> the platform console,
 * no institution and no pending invites -> the create form,
 * pending invites (even with 0 active) -> /me to accept/decline, exactly one active -> its workspace,
 * several -> /me. Fixed internal paths built from our own data (slugs are validated), never from input.
 */
export async function landingFor(db: Db, userId: string): Promise<string> {
  const [admin] = await db.select({ id: schema.users.id }).from(schema.users)
    .where(and(eq(schema.users.id, userId), eq(schema.users.isActive, true),
      eq(schema.users.isSuperAdmin, true), eq(schema.users.mustChangePassword, false))).limit(1);
  if (admin) return '/admin';
  const mine = await listMyInstitutions(db, userId);
  if (mine.length === 0) {
    const [invited] = await db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.status, 'invited')))
      .limit(1);
    return invited ? '/me' : '/institution/new';
  }
  return mine.length === 1 ? `/t/${mine[0]!.slug}` : '/me';
}
