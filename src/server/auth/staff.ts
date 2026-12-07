import { randomInt } from 'node:crypto';
import { and, eq, or } from 'drizzle-orm';
import type { Client } from '@libsql/client';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import { assertTenantWriteAccess, ensureMemberDonorTx, insertAuditRow, isPlatformAdminSession, type Ctx, type Role } from '@/db/repo';
import * as schema from '@/db/schema';
import { withWrite } from '@/db/write';
import { ulid } from '@/lib/ulid';
import type { Auth } from './auth';
import { hitLimit, limitKey, resetLimit, type Rule } from './limiter';

type Db = LibSQLDatabase<typeof schema>;

export const INVITE_LIMIT: Rule = { max: 20, windowSec: 60 * 60 }; // 20 invites/creations per tenant per hour

const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Generates a 12-char unambiguous temporary password formatted as XXXX-XXXX-XXXX. */
export function generateTempPassword(): string {
  const seg = () => Array.from({ length: 4 }, () => TEMP_ALPHABET[randomInt(TEMP_ALPHABET.length)]!).join('');
  return `${seg()}-${seg()}-${seg()}`;
}

/** Generates a simple 6-digit numeric temporary password for newly added/reset staff members. */
export function generateSixDigitTempPassword(): string {
  return String(randomInt(100_000, 1_000_000));
}

export async function checkTenantInviteLimit(
  db: Db,
  secret: string,
  tenantId: string,
  nowMs: number = Date.now(),
) {
  return hitLimit(db, limitKey(secret, 'member:invite:tenant', tenantId), INVITE_LIMIT, nowMs);
}

export async function findUserByMobile(db: Db, e164Mobile: string) {
  const syntheticEmail = `${e164Mobile}@phone.arqamiq.app`;
  const [u] = await db
    .select({
      id: schema.users.id,
      name: schema.users.name,
      mobile: schema.users.mobile,
      isActive: schema.users.isActive,
      isSuperAdmin: schema.users.isSuperAdmin,
    })
    .from(schema.users)
    .where(or(eq(schema.users.mobile, e164Mobile), eq(schema.users.email, syntheticEmail)))
    .limit(1);
  return u ?? null;
}

export async function createStaffUserAndMembership(
  deps: { auth: Auth; db: Db; client: Client },
  ctx: Ctx,
  input: {
    name: string;
    mobile: string;
    role: Role;
    headIds: readonly string[];
    meta?: { ipAddress?: string | null; userAgent?: string | null };
  },
): Promise<{ ok: true; membershipId: string; userId: string; tempPassword: string } | { ok: false; code: 'USER_EXISTS' }> {
  const authCtx = await deps.auth.$context;
  const tempPassword = generateSixDigitTempPassword();
  const passwordHash = await authCtx.password.hash(tempPassword);
  const syntheticEmail = `${input.mobile}@phone.arqamiq.app`;

  return withWrite(deps.client, async (tx) => {
    await assertTenantWriteAccess(tx, ctx);
    const [existing] = await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(or(eq(schema.users.mobile, input.mobile), eq(schema.users.email, syntheticEmail)))
      .limit(1);
    if (existing) {
      return { ok: false as const, code: 'USER_EXISTS' as const };
    }

    const userId = ulid();
    const membershipId = ulid();
    const uniqueHeads = input.role === 'collector' ? [...new Set(input.headIds)] : [];

    await tx.insert(schema.users).values({
      id: userId,
      name: input.name,
      email: syntheticEmail,
      emailVerified: false,
      mobile: input.mobile,
      locale: 'bn',
      isSuperAdmin: false,
      isActive: true,
      mustChangePassword: true,
    });

    await tx.insert(schema.authAccounts).values({
      id: ulid(),
      accountId: userId,
      providerId: 'credential',
      userId,
      password: passwordHash,
    });

    await tx.insert(schema.memberships).values({
      id: membershipId,
      tenantId: ctx.tenant.id,
      userId,
      role: input.role,
      status: 'active',
      invitedBy: ctx.user.id,
    });

    if (uniqueHeads.length > 0) {
      await tx.insert(schema.memberHeadScopes).values(
        uniqueHeads.map((headId) => ({
          tenantId: ctx.tenant.id,
          membershipId,
          headId,
        })),
      );
    }

    await ensureMemberDonorTx(tx, {
      tenantId: ctx.tenant.id,
      user: { id: userId, name: input.name, mobile: input.mobile, email: syntheticEmail },
      actorUserId: ctx.actor.id,
      effectiveUserId: ctx.user.id,
      meta: input.meta,
    });

    // Never log tempPassword in clear — record only that one was issued.
    await insertAuditRow(tx, {
      tenantId: ctx.tenant.id,
      actorUserId: ctx.actor.id,
      effectiveUserId: ctx.user.id,
      impersonationSessionId: null,
      action: 'member.create_temp_password',
      entityType: 'membership',
      entityId: membershipId,
      before: null,
      after: {
        membershipId,
        userId,
        mobile: input.mobile,
        role: input.role,
        headIds: uniqueHeads,
        tempPasswordIssued: true,
      },
      ipAddress: input.meta?.ipAddress ?? null,
      userAgent: input.meta?.userAgent ?? null,
    });

    return { ok: true as const, membershipId, userId, tempPassword };
  });
}

export async function resetMemberTempPassword(
  deps: { auth: Auth; db: Db; client: Client },
  ctx: Ctx,
  input: {
    targetUserId: string;
    membershipId: string;
    meta?: { ipAddress?: string | null; userAgent?: string | null };
  },
): Promise<{ ok: true; tempPassword: string } | { ok: false; code: 'FORBIDDEN' | 'NOT_FOUND' }> {
  const authCtx = await deps.auth.$context;
  const tempPassword = generateSixDigitTempPassword();
  const passwordHash = await authCtx.password.hash(tempPassword);

  return withWrite(deps.client, async (tx) => {
    await assertTenantWriteAccess(tx, ctx);
    const [target] = await tx.select({ isSuperAdmin: schema.users.isSuperAdmin })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .where(and(
        eq(schema.memberships.id, input.membershipId),
        eq(schema.memberships.tenantId, ctx.tenant.id),
        eq(schema.memberships.userId, input.targetUserId),
      )).limit(1);
    if (!target) return { ok: false, code: 'NOT_FOUND' };
    if (target.isSuperAdmin) return { ok: false, code: 'FORBIDDEN' };

    const updatedAcc = await tx
      .update(schema.authAccounts)
      .set({ password: passwordHash, updatedAt: new Date() })
      .where(and(eq(schema.authAccounts.userId, input.targetUserId), eq(schema.authAccounts.providerId, 'credential')))
      .returning({ id: schema.authAccounts.id });

    if (updatedAcc.length === 0) {
      await tx.insert(schema.authAccounts).values({
        id: ulid(),
        accountId: input.targetUserId,
        providerId: 'credential',
        userId: input.targetUserId,
        password: passwordHash,
      });
    }

    await tx
      .update(schema.users)
      .set({ mustChangePassword: true, updatedAt: new Date() })
      .where(eq(schema.users.id, input.targetUserId));

    // Revoke target's existing sessions so they must log in with the new temporary password and change it.
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, input.targetUserId));

    // Never log tempPassword in clear.
    await insertAuditRow(tx, {
      tenantId: ctx.tenant.id,
      actorUserId: ctx.actor.id,
      effectiveUserId: ctx.user.id,
      impersonationSessionId: null,
      action: 'member.password.reset',
      entityType: 'membership',
      entityId: input.membershipId,
      before: null,
      after: { targetUserId: input.targetUserId, tempPasswordIssued: true },
      ipAddress: input.meta?.ipAddress ?? null,
      userAgent: input.meta?.userAgent ?? null,
    });
    return { ok: true, tempPassword };
  });
}

export interface PendingInvitationDto {
  membershipId: string;
  tenantId: string;
  slug: string;
  name: string;
  nameBn: string | null;
  role: Role;
}

export async function listPendingInvitations(db: Db, userId: string): Promise<PendingInvitationDto[]> {
  return db
    .select({
      membershipId: schema.memberships.id,
      tenantId: schema.memberships.tenantId,
      slug: schema.tenants.slug,
      name: schema.tenants.name,
      nameBn: schema.tenants.nameBn,
      role: schema.memberships.role,
    })
    .from(schema.memberships)
    .innerJoin(schema.tenants, eq(schema.tenants.id, schema.memberships.tenantId))
    .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.status, 'invited')));
}

export async function respondToInvitation(
  deps: { db: Db; client: Client },
  userId: string,
  membershipId: string,
  decision: 'accept' | 'decline',
  meta?: { ipAddress?: string | null; userAgent?: string | null },
): Promise<{ ok: true; slug: string; decision: 'accept' | 'decline' } | { ok: false; code: 'NOT_FOUND' | 'TENANT_SUSPENDED' }> {
  return withWrite(deps.client, async (tx) => {
    const [row] = await tx
      .select({
        id: schema.memberships.id,
        tenantId: schema.memberships.tenantId,
        role: schema.memberships.role,
        status: schema.memberships.status,
        slug: schema.tenants.slug,
        tenantStatus: schema.tenants.status,
      })
      .from(schema.memberships)
      .innerJoin(schema.tenants, eq(schema.tenants.id, schema.memberships.tenantId))
      .where(and(eq(schema.memberships.id, membershipId), eq(schema.memberships.userId, userId)))
      .limit(1);

    if (!row || row.status !== 'invited') {
      return { ok: false as const, code: 'NOT_FOUND' as const };
    }
    if (decision === 'accept' && row.tenantStatus !== 'active') {
      return { ok: false as const, code: 'TENANT_SUSPENDED' as const };
    }

    const nextStatus = decision === 'accept' ? 'active' : 'disabled';
    await tx
      .update(schema.memberships)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(eq(schema.memberships.id, row.id));

    if (decision === 'accept') {
      const [acceptingUser] = await tx
        .select({ id: schema.users.id, name: schema.users.name, mobile: schema.users.mobile, email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      if (acceptingUser) {
        await ensureMemberDonorTx(tx, {
          tenantId: row.tenantId,
          user: acceptingUser,
          actorUserId: userId,
          effectiveUserId: userId,
          meta,
        });
      }
    }

    await insertAuditRow(tx, {
      tenantId: row.tenantId,
      actorUserId: userId,
      effectiveUserId: userId,
      impersonationSessionId: null,
      action: decision === 'accept' ? 'member.invite.accept' : 'member.invite.decline',
      entityType: 'membership',
      entityId: row.id,
      before: { status: 'invited', role: row.role },
      after: { status: nextStatus, role: row.role },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return { ok: true as const, slug: row.slug, decision };
  });
}

export async function resetInstAdminPasswordBySuperAdmin(
  deps: { auth: Auth; db: Db; client: Client },
  input: {
    actorUserId: string;
    actorSessionId: string;
    tenantId: string;
    targetUserId: string;
    reason: string;
    actorPassword: string;
    meta?: { ipAddress?: string | null; userAgent?: string | null };
  },
): Promise<
  | { ok: true; tempPassword: string }
  | { ok: false; code: 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID_PASSWORD' | 'RATE_LIMITED' }
> {
  if (!(await isPlatformAdminSession(deps.db, input.actorSessionId, input.actorUserId))) {
    return { ok: false, code: 'FORBIDDEN' };
  }

  const authCtx = await deps.auth.$context;
  const key = limitKey(authCtx.secret, 'admin-recovery:reset', input.actorUserId);
  if (!(await hitLimit(deps.db, key, { max: 5, windowSec: 900 })).allowed) {
    return { ok: false, code: 'RATE_LIMITED' };
  }

  const [actorAccount] = await deps.db
    .select({ password: schema.authAccounts.password })
    .from(schema.authAccounts)
    .where(and(eq(schema.authAccounts.providerId, 'credential'), eq(schema.authAccounts.userId, input.actorUserId)))
    .limit(1);
  if (!actorAccount?.password || !(await authCtx.password.verify({ hash: actorAccount.password, password: input.actorPassword }))) {
    return { ok: false, code: 'INVALID_PASSWORD' };
  }

  const tempPassword = generateTempPassword();
  const passwordHash = await authCtx.password.hash(tempPassword);

  const result = await withWrite(deps.client, async (tx) => {
    if (!(await isPlatformAdminSession(tx, input.actorSessionId, input.actorUserId))) {
      return { ok: false as const, code: 'FORBIDDEN' as const };
    }

    const [target] = await tx
      .select({
        membershipId: schema.memberships.id,
        role: schema.memberships.role,
        status: schema.memberships.status,
        isSuperAdmin: schema.users.isSuperAdmin,
        isActive: schema.users.isActive,
      })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .where(
        and(
          eq(schema.memberships.tenantId, input.tenantId),
          eq(schema.memberships.userId, input.targetUserId),
          eq(schema.memberships.role, 'inst_admin'),
          eq(schema.memberships.status, 'active'),
        ),
      )
      .limit(1);

    if (!target || !target.isActive) return { ok: false as const, code: 'NOT_FOUND' as const };
    if (target.isSuperAdmin) return { ok: false as const, code: 'FORBIDDEN' as const };

    const updatedAcc = await tx
      .update(schema.authAccounts)
      .set({ password: passwordHash, updatedAt: new Date() })
      .where(and(eq(schema.authAccounts.userId, input.targetUserId), eq(schema.authAccounts.providerId, 'credential')))
      .returning({ id: schema.authAccounts.id });

    if (updatedAcc.length === 0) {
      await tx.insert(schema.authAccounts).values({
        id: ulid(),
        accountId: input.targetUserId,
        providerId: 'credential',
        userId: input.targetUserId,
        password: passwordHash,
      });
    }

    await tx
      .update(schema.users)
      .set({ mustChangePassword: true, updatedAt: new Date() })
      .where(eq(schema.users.id, input.targetUserId));

    // Revoke all existing sessions for the recovered admin.
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, input.targetUserId));

    // Never log actorPassword or tempPassword in audit payloads.
    await insertAuditRow(tx, {
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      effectiveUserId: input.targetUserId,
      impersonationSessionId: null,
      action: 'admin.inst_admin_password_reset',
      entityType: 'membership',
      entityId: target.membershipId,
      before: null,
      after: {
        targetUserId: input.targetUserId,
        reason: input.reason,
        tempPasswordIssued: true,
        sessionsRevoked: true,
      },
      ipAddress: input.meta?.ipAddress ?? null,
      userAgent: input.meta?.userAgent ?? null,
    });

    return { ok: true as const, tempPassword };
  });

  if (result.ok) await resetLimit(deps.db, key);
  return result;
}
