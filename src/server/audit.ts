import { insertAuditRow, type Ctx, type Db, type TenantWriter } from '@/db/repo';

/** Keys whose values never reach the audit log: passwords, PINs, tokens, secrets, encrypted payment config. */
const SECRET_KEY = /password|passwd|passcode|^pwd|token|secret|apikey|authorization|cookie|credential|configencrypted|^otp|cvv|pin$|pinhash/;
const REDACTED = '[redacted]';
const MAX_DEPTH = 6;

/** Deep copy with secret-looking keys replaced. Plain JSON out: Dates become ISO strings, undefined is dropped. */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return typeof value === 'bigint' ? value.toString() : value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    out[k] = SECRET_KEY.test(k.toLowerCase().replace(/[^a-z0-9]/g, '')) ? REDACTED : redact(v, depth + 1);
  }
  return out;
}

export interface AuditEntry {
  /** 'entry.post', 'fund.update', 'auth.signin.failure' ... */
  action: string;
  entityType?: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const clip = (s: string | null | undefined, n: number) => (s ? s.slice(0, n) : null);

/**
 * Records a mutation. `w` MUST be the writer handed to you by tenantDb(ctx).write(): the row is then part of the
 * same transaction as the change it describes (AGENT_SKILLS rule 6). Actor = the real human, effective user =
 * whose permissions applied; they differ only while a Super Admin impersonates (P11).
 */
export function audit(w: TenantWriter, ctx: Ctx, e: AuditEntry): Promise<void> {
  const imp = ctx.impersonation as { id?: string; sessionId?: string } | null;
  return w.audit({
    actorUserId: ctx.actor.id,
    effectiveUserId: ctx.user.id,
    impersonationSessionId: imp?.id ?? imp?.sessionId ?? null,
    action: e.action,
    entityType: e.entityType ?? null,
    entityId: e.entityId ?? null,
    before: e.before === undefined ? null : redact(e.before),
    after: e.after === undefined ? null : redact(e.after),
    ipAddress: clip(e.ipAddress, 45),
    userAgent: clip(e.userAgent, 200),
  });
}

/**
 * Records a read/export event directly to `audit_logs` without requiring `ctx.writable`
 * (read-only impersonation and suspended tenants may still export reports and must be audited).
 */
export async function auditExport(db: Db, ctx: Ctx, e: AuditEntry): Promise<void> {
  const imp = ctx.impersonation as { id?: string; sessionId?: string } | null;
  await insertAuditRow(db, {
    tenantId: ctx.tenant.id,
    actorUserId: ctx.actor.id,
    effectiveUserId: ctx.user.id,
    impersonationSessionId: imp?.id ?? imp?.sessionId ?? null,
    action: e.action,
    entityType: e.entityType ?? null,
    entityId: e.entityId ?? null,
    before: e.before === undefined ? null : redact(e.before),
    after: e.after === undefined ? null : redact(e.after),
    ipAddress: clip(e.ipAddress, 45),
    userAgent: clip(e.userAgent, 200),
  });
}

/**
 * Platform-level event without a tenant (sign-up, sign-in, sign-out). Not part of any business transaction;
 * callers must not let an audit failure break the user's action, so this swallows and logs errors.
 */
export async function auditPlatform(db: Db, userId: string | null, e: AuditEntry): Promise<void> {
  try {
    await insertAuditRow(db, {
      tenantId: null,
      actorUserId: userId,
      effectiveUserId: userId,
      impersonationSessionId: null,
      action: e.action,
      entityType: e.entityType ?? null,
      entityId: e.entityId ?? null,
      before: e.before === undefined ? null : redact(e.before),
      after: e.after === undefined ? null : redact(e.after),
      ipAddress: clip(e.ipAddress, 45),
      userAgent: clip(e.userAgent, 200),
    });
  } catch (err) {
    console.error({ action: 'audit.write', event: e.action, error: err instanceof Error ? err.message : String(err) });
  }
}
