import { and, eq, gt, isNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import { authAccounts, auditLogs, impersonationSessions, memberships, sessions, tenants, users } from '@/db/schema';
import { withWrite, type Db } from '@/db/write';
import { ulid } from '@/lib/ulid';
import { trimText } from '@/lib/text';
import { getAuth } from './auth';
import { hitLimit, limitKey, resetLimit } from './limiter';
import { toPublic, getUser } from './service';

export const accessCookie = 'aq.admin_access';
const maxAgeMs = 30 * 60 * 1000;
export const accessReason = z.string().transform(trimText).pipe(z.string().min(10).max(500));

type Access = typeof impersonationSessions.$inferSelect;
type RequestDeps = ReturnType<typeof getAuth>;
type Meta = { ipAddress: string | null; userAgent: string | null };

export function accessMeta(headers: Headers): Meta {
  return {
    ipAddress: headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null,
    userAgent: headers.get('user-agent'),
  };
}

function record(db: Db, access: Access, action: string, after: Record<string, unknown>, meta: Meta) {
  return db.insert(auditLogs).values({
    id: ulid(), tenantId: access.tenantId, actorUserId: access.actorUserId,
    effectiveUserId: access.targetUserId, impersonationSessionId: access.id,
    action, entityType: 'impersonation_session', entityId: access.id, after, ...meta,
  });
}

const proof = (secret: string, originalSessionId: string, id: string) =>
  limitKey(secret, 'admin-access', JSON.stringify([originalSessionId, id]));

export async function accessTargets(db: Db) {
  return db.select({ tenantId: tenants.id, tenant: tenants.name, userId: users.id, user: users.name, mobile: users.mobile })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.status, 'active'), eq(users.isActive, true), eq(users.isSuperAdmin, false)))
    .orderBy(tenants.name, users.name);
}

export async function beginAccess(d: RequestDeps, headers: Headers, tenantId: string, targetId: string, reason: string) {
  const original = await d.auth.api.getSession({ headers });
  if (!original || !original.user.isSuperAdmin) return null;
  const now = new Date();
  const id = ulid();
  const expiresAt = new Date(Math.min(now.getTime() + maxAgeMs, new Date(original.session.expiresAt).getTime()));
  return withWrite(d.client, async (tx) => {
    const [target] = await tx.select({ slug: tenants.slug }).from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, targetId),
        eq(memberships.status, 'active'), eq(users.isSuperAdmin, false), eq(users.isActive, true))).limit(1);
    const [actor] = await tx.select({ id: users.id }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, original.session.id), isNull(sessions.impersonationSessionId),
        eq(users.isSuperAdmin, true), eq(users.isActive, true), gt(sessions.expiresAt, now))).limit(1);
    if (!target || !actor) return null;
    const meta = accessMeta(headers);
    const [access] = await tx.insert(impersonationSessions).values({
      id, tenantId, actorUserId: actor.id, targetUserId: targetId, reason, expiresAt, ...meta,
    }).returning();
    await tx.insert(sessions).values({
      id: ulid(), userId: targetId, token: proof(d.auth.options.secret!, original.session.id, id),
      expiresAt, activeTenantId: tenantId, impersonationSessionId: id, ...meta,
    });
    await record(tx, access!, 'impersonation.start', { reason }, meta);
    return { id, slug: target.slug };
  });
}

async function findAccess(d: RequestDeps, headers: Headers, id: string) {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return null;
  const original = await d.auth.api.getSession({ headers });
  if (!original) return null;
  const [match] = await d.db.select({ access: impersonationSessions, target: users, slug: tenants.slug })
    .from(impersonationSessions)
    .innerJoin(sessions, and(eq(sessions.impersonationSessionId, impersonationSessions.id),
      eq(sessions.token, proof(d.auth.options.secret!, original.session.id, id))))
    .innerJoin(users, eq(users.id, impersonationSessions.targetUserId))
    .innerJoin(tenants, eq(tenants.id, impersonationSessions.tenantId))
    .where(and(eq(impersonationSessions.id, id), eq(impersonationSessions.actorUserId, original.user.id),
      isNull(impersonationSessions.endedAt))).limit(1);
  return match ? { ...match, originalSessionId: original.session.id } : null;
}

export async function endAccess(d: RequestDeps, headers: Headers, id: string, reason: 'exit' | 'logout' | 'expired' | 'revoked') {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return;
  if (reason === 'expired') {
    const access = impersonationSessions;
    const [expired] = await d.db.select({ id: access.id }).from(access)
      .where(and(eq(access.id, id), isNull(access.endedAt), lte(access.expiresAt, new Date()))).limit(1);
    if (!expired) return;
  } else if (!(await findAccess(d, headers, id))) return;
  await withWrite(d.client, async (tx) => {
    const [ended] = await tx.update(impersonationSessions).set({ endedAt: new Date() })
      .where(and(eq(impersonationSessions.id, id), isNull(impersonationSessions.endedAt),
        reason === 'expired' ? lte(impersonationSessions.expiresAt, new Date()) : undefined)).returning();
    if (!ended) return;
    await tx.update(sessions).set({ expiresAt: new Date(0) }).where(eq(sessions.impersonationSessionId, id));
    await record(tx, ended, 'impersonation.end', { reason }, accessMeta(headers));
  });
}

export async function readAccess(d: RequestDeps, headers: Headers, id: string) {
  const match = await findAccess(d, headers, id);
  if (!match) {
    await endAccess(d, headers, id, 'expired');
    return null;
  }
  if (match.access.expiresAt.getTime() <= Date.now()) {
    await endAccess(d, headers, id, 'expired');
    return null;
  }
  const actor = await getUser({ ...d, headers });
  const [privilege] = await d.db.select({ isSuperAdmin: users.isSuperAdmin })
    .from(users).where(eq(users.id, match.access.actorUserId)).limit(1);
  if (!actor || !privilege?.isSuperAdmin || !match.target.isActive || match.target.isSuperAdmin) {
    await endAccess(d, headers, id, 'revoked');
    return null;
  }
  return { ...match, actor, target: toPublic(match.target) };
}

export async function elevateAccess(d: RequestDeps, headers: Headers, id: string, password: string, reason: string) {
  const match = await readAccess(d, headers, id);
  if (!match || match.access.mode !== 'read') return false;
  const auth = await d.auth.$context;
  const key = limitKey(auth.secret, 'admin-access:elevate', match.actor.id);
  if (!(await hitLimit(d.db, key, { max: 5, windowSec: 900 })).allowed) return false;
  const [account] = await d.db.select({ password: authAccounts.password }).from(authAccounts)
    .where(and(eq(authAccounts.providerId, 'credential'), eq(authAccounts.userId, match.actor.id))).limit(1);
  if (!account?.password || !(await auth.password.verify({ hash: account.password, password }))) return false;
  const changed = await withWrite(d.client, async (tx) => {
    const now = new Date();
    const [access] = await tx.update(impersonationSessions).set({ mode: 'write', elevatedAt: now, elevationReason: reason })
      .where(and(eq(impersonationSessions.id, id), eq(impersonationSessions.mode, 'read'),
        isNull(impersonationSessions.endedAt), gt(impersonationSessions.expiresAt, now))).returning();
    if (!access) return false;
    await record(tx, access, 'impersonation.elevate', { reason }, accessMeta(headers));
    return true;
  });
  if (changed) await resetLimit(d.db, key);
  return changed;
}
