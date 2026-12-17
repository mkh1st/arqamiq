import { isAPIError } from 'better-auth/api';
import { and, eq, ne, or } from 'drizzle-orm';
import type { Client } from '@libsql/client';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import { z } from 'zod';
import * as schema from '@/db/schema';
import { withWrite } from '@/db/write';
import { isSyntheticEmail, parseIdentifier } from '@/lib/mobile';
import { auditPlatform } from '@/server/audit';
import { insertAuditRow } from '@/db/repo';
import type { Auth } from './auth';
import { clientIp } from './client-ip';
import { hitLimit, limitKey, resetLimit, type Rule } from './limiter';

/**
 * Sign-up / sign-in / sign-out / current user. This is the ONLY place users are created or
 * authenticated (the raw Better Auth HTTP routes for that are disabled). Server actions are thin
 * wrappers around these functions, so everything below is tested without a browser.
 */
export const LIMITS = {
  signInPerIdentifier: { max: 5, windowSec: 15 * 60 } as Rule, // follows the ACCOUNT, whatever the IP
  signInPerIp: { max: 60, windowSec: 15 * 60 } as Rule, // generous: mosques and carriers share NAT addresses
  signUpPerIp: { max: 10, windowSec: 60 * 60 } as Rule,
};

export interface AuthDeps {
  auth: Auth;
  db: LibSQLDatabase<typeof schema>;
  headers: Headers;
  /** Test hooks. */
  now?: () => number;
  limits?: Partial<typeof LIMITS>;
}

/** What the UI may know about a user. The hidden synthetic e-mail never appears here. */
export interface PublicUser {
  id: string;
  name: string;
  mobile: string | null;
  email: string | null;
  locale: 'bn' | 'en';
  mustChangePassword: boolean;
}

export type SignUpResult =
  | { ok: true; user: PublicUser; setCookies: string[] }
  | { ok: false; code: 'INVALID_INPUT'; fieldErrors: Record<string, string[]> }
  | { ok: false; code: 'ACCOUNT_EXISTS' | 'SERVER_ERROR' }
  | { ok: false; code: 'RATE_LIMITED'; retryAfterSec: number };

export type SignInResult =
  | { ok: true; user: PublicUser; setCookies: string[] }
  | { ok: false; code: 'INVALID_CREDENTIALS' | 'SERVER_ERROR' }
  | { ok: false; code: 'RATE_LIMITED'; retryAfterSec: number };

const blank = /^[\s​-‍﻿]*$/;
const signUpSchema = z.object({
  name: z.string().trim().min(1, 'required').max(100, 'tooLong').refine((s) => !blank.test(s), 'required'),
  identifier: z.string().trim().max(254, 'invalid'),
  password: z.string().min(8, 'tooShort').max(128, 'tooLong').refine((s) => /\S/.test(s), 'tooShort'),
});
const signInSchema = z.object({ identifier: z.string().max(254), password: z.string().min(1).max(128) });

export async function updateOwnProfile(d: AuthDeps & { client: Client }, userId: string, input: unknown) {
  const parsed = signUpSchema.shape.name.safeParse(input);
  if (!parsed.success) return 'invalid' as const;
  return withWrite(d.client, async (tx) => {
    const [previous] = await tx.select({
      name: schema.users.name, active: schema.users.isActive, mustChangePassword: schema.users.mustChangePassword,
    }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
    if (!previous?.active || previous.mustChangePassword) return 'forbidden' as const;
    if (previous.name === parsed.data) return 'saved' as const;
    await tx.update(schema.users).set({ name: parsed.data, updatedAt: new Date() }).where(eq(schema.users.id, userId));
    await insertAuditRow(tx, {
      tenantId: null, actorUserId: userId, effectiveUserId: userId, impersonationSessionId: null,
      action: 'user.profile.update', entityType: 'user', entityId: userId,
      before: { name: previous.name }, after: { name: parsed.data }, ipAddress: null, userAgent: null,
    });
    return 'saved' as const;
  });
}

const limits = (d: AuthDeps) => ({ ...LIMITS, ...d.limits });
const nowMs = (d: AuthDeps) => (d.now ? d.now() : Date.now());
const secretOf = (d: AuthDeps) => d.auth.options.secret as string;

export const toPublic = (u: {
  id: string;
  name: string;
  email: string;
  mobile?: string | null;
  locale?: string | null;
  mustChangePassword?: boolean | null;
}): PublicUser => ({
  id: u.id,
  name: u.name,
  mobile: u.mobile ?? null,
  email: isSyntheticEmail(u.email) ? null : u.email,
  locale: u.locale === 'en' ? 'en' : 'bn',
  mustChangePassword: Boolean(u.mustChangePassword),
});

/** One audit row for an auth event. Never carries a password, token or raw identifier (only an HMAC of it). */
const authEvent = (d: AuthDeps, userId: string | null, action: string, after?: Record<string, unknown>) =>
  auditPlatform(d.db, userId, {
    action,
    ...(userId ? { entityType: 'user', entityId: userId } : {}),
    after,
    ipAddress: clientIp(d.headers),
    userAgent: d.headers.get('user-agent'),
  });

const setCookiesOf = (h: Headers | undefined): string[] => (h ? h.getSetCookie() : []);

function log(action: string, e: unknown) {
  // never log passwords, identifiers or tokens
  console.error({ action, error: e instanceof Error ? e.message : String(e) });
}

export async function signUp(d: AuthDeps, input: unknown): Promise<SignUpResult> {
  const parsed = signUpSchema.safeParse(input);
  const fieldErrors: Record<string, string[]> = parsed.success ? {} : { ...z.flattenError(parsed.error).fieldErrors };
  const raw = (input ?? {}) as { identifier?: unknown };
  const id = parsed.success ? parseIdentifier(parsed.data.identifier) : typeof raw.identifier === 'string' ? parseIdentifier(raw.identifier) : null;
  if (!id) fieldErrors.identifier = ['invalid'];
  if (!parsed.success || !id) return { ok: false, code: 'INVALID_INPUT', fieldErrors };

  const lim = limits(d);
  const ip = await hitLimit(d.db, limitKey(secretOf(d), 'signup:ip', clientIp(d.headers)), lim.signUpPerIp, nowMs(d));
  if (!ip.allowed) return { ok: false, code: 'RATE_LIMITED', retryAfterSec: ip.retryAfterSec };

  try {
    // Only these four fields are ever sent: nothing from the form can reach privileged columns.
    const res = await d.auth.api.signUpEmail({
      body: { name: parsed.data.name, email: id.email, password: parsed.data.password, ...(id.mobile ? { mobile: id.mobile } : {}) },
      headers: d.headers,
      returnHeaders: true,
    });
    await authEvent(d, res.response.user.id, 'auth.signup');
    return {
      ok: true,
      user: toPublic({ id: res.response.user.id, name: res.response.user.name, email: res.response.user.email, mobile: id.mobile, locale: 'bn', mustChangePassword: false }),
      setCookies: setCookiesOf(res.headers),
    };
  } catch (e) {
    const code = isAPIError(e) ? String((e.body as { code?: string } | undefined)?.code ?? '') : '';
    if (/USER_ALREADY_EXISTS/.test(code)) return { ok: false, code: 'ACCOUNT_EXISTS' };
    // Two simultaneous sign-ups: the loser hits the UNIQUE index and Better Auth reports a generic failure.
    // Whatever the wrapper says, if the account now exists that is the real reason.
    const clash = await d.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(id.mobile ? or(eq(schema.users.email, id.email), eq(schema.users.mobile, id.mobile)) : eq(schema.users.email, id.email))
      .limit(1)
      .catch(() => []);
    if (clash.length) return { ok: false, code: 'ACCOUNT_EXISTS' };
    log('auth.signUp', e);
    return { ok: false, code: 'SERVER_ERROR' };
  }
}

export async function signIn(d: AuthDeps, input: unknown): Promise<SignInResult> {
  const lim = limits(d);
  const t = nowMs(d);
  const parsed = signInSchema.safeParse(input);
  const ident = parsed.success ? parseIdentifier(parsed.data.identifier) : null;

  // Count the attempt BEFORE checking anything, for accounts that do not exist too: no oracle.
  const ipHit = await hitLimit(d.db, limitKey(secretOf(d), 'signin:ip', clientIp(d.headers)), lim.signInPerIp, t);
  const idKey = limitKey(secretOf(d), 'signin:id', ident?.email ?? 'invalid');
  const idHit = ident ? await hitLimit(d.db, idKey, lim.signInPerIdentifier, t) : null;
  if (!ipHit.allowed || (idHit && !idHit.allowed)) {
    // one row when the limit first trips, not one per blocked attempt (an attacker must not be able to flood the log)
    if (ipHit.count === lim.signInPerIp.max + 1 || idHit?.count === lim.signInPerIdentifier.max + 1) {
      await authEvent(d, null, 'auth.signin.lockout', { scope: idHit && !idHit.allowed ? 'account' : 'ip', identifierHash: idKey });
    }
    return { ok: false, code: 'RATE_LIMITED', retryAfterSec: Math.max(ipHit.allowed ? 0 : ipHit.retryAfterSec, idHit && !idHit.allowed ? idHit.retryAfterSec : 0) };
  }

  const ctx = await d.auth.$context;
  if (!parsed.success || !ident) {
    await ctx.password.hash('x'.repeat(12)); // same cost as a real attempt
    await authEvent(d, null, 'auth.signin.failure', { identifierHash: idKey });
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  const [row] = await d.db.select({ isActive: schema.users.isActive }).from(schema.users).where(eq(schema.users.email, ident.email)).limit(1);
  if (row && !row.isActive) {
    await ctx.password.hash(parsed.data.password); // a deactivated account must not be distinguishable by timing
    await authEvent(d, null, 'auth.signin.failure', { identifierHash: idKey });
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  try {
    // Read any presented session BEFORE signInEmail: when the browser holds a stale/revoked session cookie,
    // getSession() clears aq.session_token via nextCookies(), so calling it after signInEmail would wipe the new cookie.
    const old = await d.auth.api.getSession({ headers: d.headers }).catch(() => null);
    const res = await d.auth.api.signInEmail({ body: { email: ident.email, password: parsed.data.password }, headers: d.headers, returnHeaders: true });

    // Session fixation: if the browser arrived with a live session, revoke it now that a new one exists.
    // Deleted directly (not via signOut) so no cookie-clearing header can undo the new cookie.
    if (old && old.session.token !== res.response.token) await ctx.internalAdapter.deleteSession(old.session.token);

    await resetLimit(d.db, idKey);
    const [u] = await d.db.select().from(schema.users).where(eq(schema.users.id, res.response.user.id)).limit(1);
    await authEvent(d, res.response.user.id, 'auth.signin.success');
    return { ok: true, user: toPublic(u!), setCookies: setCookiesOf(res.headers) };
  } catch (e) {
    if (isAPIError(e) && (e.status === 401 || e.status === 400 || e.status === 'UNAUTHORIZED' || e.status === 'BAD_REQUEST')) {
      await authEvent(d, null, 'auth.signin.failure', { identifierHash: idKey });
      return { ok: false, code: 'INVALID_CREDENTIALS' };
    }
    log('auth.signIn', e);
    return { ok: false, code: 'SERVER_ERROR' };
  }
}

export async function signOut(d: AuthDeps): Promise<{ ok: true; setCookies: string[] }> {
  const who = await d.auth.api.getSession({ headers: d.headers }).catch(() => null);
  if (who) await authEvent(d, who.user.id, 'auth.signout');
  try {
    const res = await d.auth.api.signOut({ headers: d.headers, returnHeaders: true });
    return { ok: true, setCookies: setCookiesOf(res.headers) };
  } catch {
    return { ok: true, setCookies: [] }; // nothing to sign out of
  }
}

/** The signed-in user for this request, or null (no cookie, expired, revoked, tampered, or deactivated). */
export async function getUser(d: AuthDeps): Promise<PublicUser | null> {
  const s = await d.auth.api.getSession({ headers: d.headers }).catch(() => null);
  if (!s) return null;
  const [u] = await d.db.select().from(schema.users).where(eq(schema.users.id, s.user.id)).limit(1);
  return u && u.isActive ? toPublic(u) : null;
}

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'required').max(128, 'tooLong'),
  newPassword: z.string().min(8, 'tooShort').max(128, 'tooLong').refine((s) => /\S/.test(s), 'tooShort'),
});

export type ChangePasswordResult =
  | { ok: true }
  | { ok: false; code: 'INVALID_INPUT'; fieldErrors: Record<string, string[]> }
  | { ok: false; code: 'INVALID_CREDENTIALS' | 'SERVER_ERROR' };

/**
 * Verifies the current password, sets a new scrypt hash, clears `mustChangePassword`,
 * revokes any other active sessions of the user, and audits the event.
 */
export async function changePassword(
  d: AuthDeps & { client: Client },
  userId: string,
  input: unknown,
): Promise<ChangePasswordResult> {
  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>,
    };
  }

  try {
    const authCtx = await d.auth.$context;
    const [acc] = await d.db
      .select({ id: schema.authAccounts.id, password: schema.authAccounts.password })
      .from(schema.authAccounts)
      .where(and(eq(schema.authAccounts.userId, userId), eq(schema.authAccounts.providerId, 'credential')))
      .limit(1);

    if (!acc?.password) return { ok: false, code: 'INVALID_CREDENTIALS' };
    const matches = await authCtx.password.verify({ hash: acc.password, password: parsed.data.currentPassword });
    if (!matches) return { ok: false, code: 'INVALID_CREDENTIALS' };

    const newHash = await authCtx.password.hash(parsed.data.newPassword);
    const curSession = await d.auth.api.getSession({ headers: d.headers }).catch(() => null);

    await withWrite(d.client, async (tx) => {
      await tx
        .update(schema.authAccounts)
        .set({ password: newHash, updatedAt: new Date() })
        .where(eq(schema.authAccounts.id, acc.id));
      await tx
        .update(schema.users)
        .set({ mustChangePassword: false, updatedAt: new Date() })
        .where(eq(schema.users.id, userId));
      if (curSession?.session.token) {
        await tx
          .delete(schema.sessions)
          .where(and(eq(schema.sessions.userId, userId), ne(schema.sessions.token, curSession.session.token)));
      } else {
        await tx.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
      }
    });

    await authEvent(d, userId, 'auth.password.change');
    return { ok: true };
  } catch (e) {
    log('auth.changePassword', e);
    return { ok: false, code: 'SERVER_ERROR' };
  }
}

export interface AuthProviderStatus {
  hasCredential: boolean;
  hasGoogle: boolean;
  allowGoogleLink: boolean;
}

/** Returns which sign-in methods a user currently has linked (without exposing provider IDs or tokens). */
export async function getAuthProviders(db: LibSQLDatabase<typeof schema>, userId: string): Promise<AuthProviderStatus> {
  const [userRow] = await db
    .select({ isSuperAdmin: schema.users.isSuperAdmin })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  const accounts = await db
    .select({ providerId: schema.authAccounts.providerId })
    .from(schema.authAccounts)
    .where(eq(schema.authAccounts.userId, userId));
  return {
    hasCredential: accounts.some((a) => a.providerId === 'credential'),
    hasGoogle: accounts.some((a) => a.providerId === 'google'),
    allowGoogleLink: Boolean(userRow && !userRow.isSuperAdmin),
  };
}

export type UnlinkGoogleResult = 'unlinked' | 'no_password' | 'not_linked' | 'forbidden' | 'failed';

/**
 * Unlinks a user's Google account inside a write transaction and writes an audit row.
 * Refuses if the user has no password credential so they cannot lock themselves out.
 */
export async function unlinkGoogleAccount(
  d: AuthDeps & { client: Client },
  userId: string,
): Promise<UnlinkGoogleResult> {
  try {
    return await withWrite(d.client, async (tx) => {
      const [u] = await tx
        .select({
          isActive: schema.users.isActive,
          mustChangePassword: schema.users.mustChangePassword,
          isSuperAdmin: schema.users.isSuperAdmin,
        })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      if (!u?.isActive || u.mustChangePassword || u.isSuperAdmin) return 'forbidden' as const;

      const accounts = await tx
        .select({ id: schema.authAccounts.id, providerId: schema.authAccounts.providerId })
        .from(schema.authAccounts)
        .where(eq(schema.authAccounts.userId, userId));
      const googleAcc = accounts.find((a) => a.providerId === 'google');
      if (!googleAcc) return 'not_linked' as const;
      if (!accounts.some((a) => a.providerId === 'credential')) return 'no_password' as const;

      await tx
        .delete(schema.authAccounts)
        .where(and(eq(schema.authAccounts.id, googleAcc.id), eq(schema.authAccounts.userId, userId)));
      await insertAuditRow(tx, {
        tenantId: null,
        actorUserId: userId,
        effectiveUserId: userId,
        impersonationSessionId: null,
        action: 'auth.google.unlink',
        entityType: 'user',
        entityId: userId,
        before: { provider: 'google' },
        after: null,
        ipAddress: clientIp(d.headers),
        userAgent: d.headers.get('user-agent'),
      });
      return 'unlinked' as const;
    });
  } catch (e) {
    log('auth.unlinkGoogle', e);
    return 'failed';
  }
}
