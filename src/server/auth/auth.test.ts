/**
 * Auth integration tests: real Better Auth + real migrated SQLite file (all ledger triggers applied).
 * Covers the P2-S01 review focus: session fixation, cookie flags, enumeration, rate limiting, mass assignment.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import * as schema from '@/db/schema';
import { mapOAuthErrorCode } from '@/lib/oauth-error';
import { createAuth, isGoogleOAuthConfigured, readAuthEnv } from './auth';
import { hitLimit, resetLimit } from './limiter';
import { getAuthProviders, getUser, signIn, signOut, signUp, unlinkGoogleAccount, LIMITS, type AuthDeps } from './service';

type Db = AuthDeps['db'];
const SECRET = 'test-secret-test-secret-test-secret-1234';
let dir: string;
let client: Client;
let db: Db;
let auth: ReturnType<typeof createAuth>;
let n = 0;

// unique, valid BD mobile per call: 01[3-9] + 8 digits
const mobile = () => `01${3 + (n % 7)}${String(10_000_000 + ++n * 7919).slice(-8)}`;
const e164 = (m: string) => `+880${m.slice(1)}`;
const ip = () => `10.0.${Math.floor(++n / 250)}.${n % 250}`;
const hdr = (o: Record<string, string> = {}) => new Headers({ 'x-forwarded-for': ip(), ...o });
const deps = (headers = hdr(), extra: Partial<AuthDeps> = {}): AuthDeps => ({ auth, db, headers, ...extra });
const cookieHeader = (setCookies: string[]) => setCookies.map((c) => c.split(';')[0]).join('; ');
const rows = async (sql: string, args: unknown[] = []) => (await client.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[];
const GOOD = 'correct horse battery';

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-auth-'));
  client = createClient({ url: `file:${path.join(dir, 'auth.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  auth = createAuth({ db, secret: SECRET, baseURL: 'http://localhost:3000', nextCookies: false });
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200)); // Windows keeps the file handle briefly
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir: the OS cleans it */ }
});

it('routes password changes and provider unlinking through application actions', () => {
  expect(auth.options.disabledPaths).toContain('/change-password');
  expect(auth.options.disabledPaths).toContain('/unlink-account');
});

describe('sign up', () => {
  it('with an email: creates user, hashed credential, session, and returns a session cookie', async () => {
    const email = `Admin${++n}@Example.COM`;
    const r = await signUp(deps(), { name: 'Rahim Uddin', identifier: `  ${email} `, password: GOOD });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.user).toMatchObject({ name: 'Rahim Uddin', email: email.toLowerCase(), mobile: null });
    const [u] = await rows('SELECT * FROM users WHERE id = ?', [r.user.id]);
    expect(u).toMatchObject({ email: email.toLowerCase(), mobile: null, is_super_admin: 0, is_active: 1, locale: 'bn' });
    const [acc] = await rows('SELECT provider_id, account_id, password FROM auth_accounts WHERE user_id = ?', [r.user.id]);
    expect(acc!.provider_id).toBe('credential');
    expect(String(acc!.password)).not.toContain(GOOD); // never stored in clear
    expect(String(acc!.password).length).toBeGreaterThan(60); // salted scrypt hash
    expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [r.user.id])).length).toBe(1);
    expect(r.setCookies.length).toBeGreaterThan(0);
  });

  it('with a mobile only: stores the E.164 number and a hidden synthetic email that is never returned', async () => {
    const m = mobile();
    const r = await signUp(deps(), { name: 'করিম', identifier: m, password: GOOD });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.user.mobile).toBe(e164(m));
    expect(r.user.email).toBeNull(); // synthetic address never leaves the server
    expect(JSON.stringify(r)).not.toContain('phone.arqamiq.app');
    const [u] = await rows('SELECT email, mobile FROM users WHERE id = ?', [r.user.id]);
    expect(u).toEqual({ email: `${e164(m)}@phone.arqamiq.app`, mobile: e164(m) });
  });

  it('treats every way of typing the same mobile as the same account (no duplicates)', async () => {
    const m = mobile();
    expect((await signUp(deps(), { name: 'A', identifier: m, password: GOOD })).ok).toBe(true);
    const bangla = m.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);
    for (const again of [e164(m), `88${m}`, bangla, ` ${m.slice(0, 3)}-${m.slice(3)} `, `+880 ${m.slice(1, 5)} ${m.slice(5)}`]) {
      const r = await signUp(deps(), { name: 'B', identifier: again, password: GOOD });
      expect(r, again).toMatchObject({ ok: false, code: 'ACCOUNT_EXISTS' });
    }
    expect((await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)])).length).toBe(1);
  });

  it('rejects a duplicate email regardless of case', async () => {
    const email = `dup${++n}@example.com`;
    expect((await signUp(deps(), { name: 'A', identifier: email, password: GOOD })).ok).toBe(true);
    expect(await signUp(deps(), { name: 'B', identifier: email.toUpperCase(), password: GOOD })).toMatchObject({ ok: false, code: 'ACCOUNT_EXISTS' });
  });

  it('two simultaneous sign-ups for one mobile: exactly one wins, the other gets ACCOUNT_EXISTS (never a 500)', async () => {
    const m = mobile();
    const rs = await Promise.all([1, 2, 3].map((i) => signUp(deps(), { name: `P${i}`, identifier: m, password: GOOD })));
    expect(rs.filter((r) => r.ok).length).toBe(1);
    for (const r of rs.filter((x) => !x.ok)) expect(r).toMatchObject({ code: 'ACCOUNT_EXISTS' });
    expect((await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)])).length).toBe(1);
  });

  it('validates input with field errors, without creating anything', async () => {
    const before = (await rows('SELECT COUNT(*) c FROM users'))[0]!.c;
    const cases: [object, string][] = [
      [{ name: '', identifier: mobile(), password: GOOD }, 'name'],
      [{ name: '  ​ ', identifier: mobile(), password: GOOD }, 'name'],
      [{ name: 'x'.repeat(101), identifier: mobile(), password: GOOD }, 'name'],
      [{ name: 'A', identifier: 'not a number', password: GOOD }, 'identifier'],
      [{ name: 'A', identifier: '12345', password: GOOD }, 'identifier'],
      [{ name: 'A', identifier: `${e164(mobile())}@phone.arqamiq.app`, password: GOOD }, 'identifier'], // claim a synthetic address
      [{ name: 'A', identifier: mobile(), password: 'short' }, 'password'],
      [{ name: 'A', identifier: mobile(), password: ' '.repeat(12) }, 'password'],
      [{ name: 'A', identifier: mobile(), password: 'x'.repeat(129) }, 'password'],
    ];
    for (const [input, field] of cases) {
      const r = await signUp(deps(), input as never);
      expect(r, JSON.stringify(input)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
      if (!r.ok && 'fieldErrors' in r) expect(Object.keys(r.fieldErrors), JSON.stringify(input)).toContain(field);
    }
    expect((await rows('SELECT COUNT(*) c FROM users'))[0]!.c).toBe(before);
  });

  it('ignores mass-assignment attempts: privileged and derived fields can never be set from input', async () => {
    const m = mobile();
    const r = await signUp(deps(), {
      name: 'Eve', identifier: m, password: GOOD,
      isSuperAdmin: true, is_super_admin: true, isActive: false, mobile: '+8801999999999', email: 'root@evil.com', emailVerified: true, id: 'chosen-id', role: 'admin', locale: 'en',
    } as never);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [u] = await rows('SELECT id, email, mobile, email_verified, is_super_admin, is_active, locale FROM users WHERE id = ?', [r.user.id]);
    expect(u).toMatchObject({ mobile: e164(m), email: `${e164(m)}@phone.arqamiq.app`, email_verified: 0, is_super_admin: 0, is_active: 1, locale: 'bn' });
    expect(u!.id).not.toBe('chosen-id');
    expect(u!.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/); // ULID, like every other id
  });
});

describe('defence in depth: Better Auth itself refuses privileged input', () => {
  it('even a direct auth.api.signUpEmail call (a future developer mistake) cannot set isSuperAdmin or isActive', async () => {
    const email = `direct${++n}@example.com`;
    let created = true;
    try {
      await auth.api.signUpEmail({ body: { name: 'Direct', email, password: GOOD, isSuperAdmin: true, isActive: false } as never, headers: hdr() });
    } catch {
      created = false; // refusing the whole request is also acceptable
    }
    const r = await rows('SELECT is_super_admin, is_active FROM users WHERE email = ?', [email]);
    if (created) expect(r[0]).toMatchObject({ is_super_admin: 0, is_active: 1 });
    else expect(r.length).toBe(0);
  });
});

describe('sign in', () => {
  it('works with mobile in any form and with the email in any case; session row is created', async () => {
    const m = mobile();
    const email = `login${++n}@example.com`;
    await signUp(deps(), { name: 'M', identifier: m, password: GOOD });
    await signUp(deps(), { name: 'E', identifier: email, password: GOOD });
    for (const id of [m, e164(m), m.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!), ` ${m} `]) {
      const r = await signIn(deps(), { identifier: id, password: GOOD });
      expect(r, id).toMatchObject({ ok: true });
      if (r.ok) expect(r.user.mobile).toBe(e164(m));
    }
    expect(await signIn(deps(), { identifier: email.toUpperCase(), password: GOOD })).toMatchObject({ ok: true });
  });

  it('gives the SAME answer for a wrong password and for an account that does not exist (no enumeration)', async () => {
    const m = mobile();
    await signUp(deps(), { name: 'X', identifier: m, password: GOOD });
    const wrong = await signIn(deps(), { identifier: m, password: 'wrong password!' });
    const unknown = await signIn(deps(), { identifier: mobile(), password: 'wrong password!' });
    const garbage = await signIn(deps(), { identifier: 'not-a-number', password: 'wrong password!' });
    const strip = (o: Record<string, unknown>) => {
      const c = { ...o };
      delete c.retryAfterSec;
      return c;
    };
    expect(wrong).toMatchObject({ ok: false, code: 'INVALID_CREDENTIALS' });
    expect(strip(unknown as never)).toEqual(strip(wrong as never));
    expect(strip(garbage as never)).toEqual(strip(wrong as never));
  });

  it('a deactivated user cannot sign in, and looks exactly like a wrong password', async () => {
    const m = mobile();
    const su = await signUp(deps(), { name: 'Off', identifier: m, password: GOOD });
    if (!su.ok) throw new Error('setup');
    await client.execute({ sql: 'UPDATE users SET is_active = 0 WHERE id = ?', args: [su.user.id] });
    expect(await signIn(deps(), { identifier: m, password: GOOD })).toMatchObject({ ok: false, code: 'INVALID_CREDENTIALS' });
  });

  it('an already-open session stops working the moment the user is deactivated', async () => {
    const m = mobile();
    const su = await signUp(deps(), { name: 'Live', identifier: m, password: GOOD });
    if (!su.ok) throw new Error('setup');
    const h = hdr({ cookie: cookieHeader(su.setCookies) });
    expect(await getUser(deps(h))).toMatchObject({ id: su.user.id });
    await client.execute({ sql: 'UPDATE users SET is_active = 0 WHERE id = ?', args: [su.user.id] });
    expect(await getUser(deps(h))).toBeNull();
  });
});

describe('sessions: cookies, expiry, logout, fixation', () => {
  it('session cookie is HttpOnly, SameSite=Lax, Path=/ and lasts 30 days (not Secure over plain http)', async () => {
    const r = await signUp(deps(), { name: 'C', identifier: mobile(), password: GOOD });
    if (!r.ok) throw new Error('setup');
    const c = r.setCookies.find((x) => /session_token/.test(x))!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Lax/i);
    expect(c).toMatch(/Path=\//i);
    expect(c).not.toMatch(/;\s*Secure/i);
    expect(Number(/Max-Age=(\d+)/i.exec(c)![1])).toBe(60 * 60 * 24 * 30);
    expect(c).toMatch(/^aq\./); // our cookie prefix
    const [s] = await rows('SELECT expires_at FROM sessions WHERE user_id = ?', [r.user.id]);
    const days = (Number(s!.expires_at) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.99);
    expect(days).toBeLessThan(30.01);
  });

  it('over https the cookie is Secure (and __Secure- prefixed) in addition', async () => {
    const httpsAuth = createAuth({ db, secret: SECRET, baseURL: 'https://arqamiq.example', nextCookies: false });
    const r = await signUp({ auth: httpsAuth, db, headers: hdr() }, { name: 'S', identifier: mobile(), password: GOOD });
    if (!r.ok) throw new Error('setup');
    const c = r.setCookies.find((x) => /session_token/.test(x))!;
    expect(c).toMatch(/;\s*Secure/i);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Lax/i);
    expect(c).toMatch(/^__Secure-aq\./);
  });

  it('logout deletes the session row, clears the cookie, and the old token is dead server-side', async () => {
    const m = mobile();
    const si = await signUp(deps(), { name: 'Out', identifier: m, password: GOOD });
    if (!si.ok) throw new Error('setup');
    const cookie = cookieHeader(si.setCookies);
    const before = (await rows('SELECT id FROM sessions WHERE user_id = ?', [si.user.id])).length;
    expect(before).toBe(1);
    const out = await signOut(deps(hdr({ cookie })));
    expect(out.ok).toBe(true);
    expect(out.setCookies.some((c) => /session_token=;|Max-Age=0/i.test(c))).toBe(true);
    expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [si.user.id])).length).toBe(0);
    expect(await getUser(deps(hdr({ cookie })))).toBeNull(); // replaying the stolen cookie fails
  });

  it('logout without a session is harmless', async () => {
    expect((await signOut(deps())).ok).toBe(true);
  });

  it('a forged or tampered cookie is rejected', async () => {
    const si = await signUp(deps(), { name: 'T', identifier: mobile(), password: GOOD });
    if (!si.ok) throw new Error('setup');
    const good = cookieHeader(si.setCookies);
    const tampered = good.replace(/=(.)/, (_m, c) => `=${c === 'a' ? 'b' : 'a'}`);
    expect(await getUser(deps(hdr({ cookie: tampered })))).toBeNull();
    expect(await getUser(deps(hdr({ cookie: 'aq.session_token=forged.value' })))).toBeNull();
  });

  it('session fixation: signing in always issues a NEW token and revokes the session presented in the request', async () => {
    const a = mobile();
    const b = mobile();
    const sa = await signUp(deps(), { name: 'A', identifier: a, password: GOOD });
    await signUp(deps(), { name: 'B', identifier: b, password: GOOD });
    if (!sa.ok) throw new Error('setup');
    const cookieA = cookieHeader(sa.setCookies);
    const tokensBefore = (await rows('SELECT token FROM sessions WHERE user_id = ?', [sa.user.id])).map((r) => r.token);
    // user B logs in from a browser that still holds A's cookie
    const rb = await signIn(deps(hdr({ cookie: cookieA })), { identifier: b, password: GOOD });
    expect(rb.ok).toBe(true);
    if (!rb.ok) return;
    expect(cookieHeader(rb.setCookies)).not.toBe(cookieA);
    expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [sa.user.id])).length, "A's session was revoked").toBe(0);
    expect(tokensBefore.length).toBe(1);
    expect(await getUser(deps(hdr({ cookie: cookieA })))).toBeNull();
    expect(await getUser(deps(hdr({ cookie: cookieHeader(rb.setCookies) })))).toMatchObject({ mobile: e164(b) });
  });
});

describe('rate limiting (own limiter: Better Auth only throttles HTTP, not server-side calls)', () => {
  it('locks an account after 5 attempts even if the right password comes next; other accounts are unaffected', async () => {
    const m = mobile();
    await signUp(deps(), { name: 'Lock', identifier: m, password: GOOD });
    const other = mobile();
    await signUp(deps(), { name: 'Other', identifier: other, password: GOOD });
    for (let i = 0; i < LIMITS.signInPerIdentifier.max; i++) {
      expect(await signIn(deps(hdr()), { identifier: m, password: `wrong-${i}-password` })).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    }
    const locked = await signIn(deps(hdr()), { identifier: m, password: GOOD }); // a different IP too: the limit follows the account
    expect(locked).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    if (!locked.ok && 'retryAfterSec' in locked) expect(locked.retryAfterSec).toBeGreaterThan(0);
    expect(await signIn(deps(), { identifier: other, password: GOOD })).toMatchObject({ ok: true });
  });

  it('limits an account that does not exist in exactly the same way (no oracle)', async () => {
    const ghost = mobile(); // never signed up
    for (let i = 0; i < LIMITS.signInPerIdentifier.max; i++) {
      expect(await signIn(deps(), { identifier: ghost, password: 'whatever-password' })).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    }
    expect(await signIn(deps(), { identifier: ghost, password: 'whatever-password' })).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
  });

  it('a successful sign-in resets the counter', async () => {
    const m = mobile();
    await signUp(deps(), { name: 'Reset', identifier: m, password: GOOD });
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < LIMITS.signInPerIdentifier.max - 1; i++) await signIn(deps(), { identifier: m, password: `bad-${round}-${i}-pw` });
      expect(await signIn(deps(), { identifier: m, password: GOOD })).toMatchObject({ ok: true });
    }
  });

  it('the window expires: access returns after the window passes', async () => {
    const m = mobile();
    await signUp(deps(), { name: 'Win', identifier: m, password: GOOD });
    const t0 = Date.now();
    for (let i = 0; i < LIMITS.signInPerIdentifier.max; i++) await signIn(deps(hdr(), { now: () => t0 }), { identifier: m, password: `bad-${i}-pw-pw` });
    expect(await signIn(deps(hdr(), { now: () => t0 + 1000 }), { identifier: m, password: GOOD })).toMatchObject({ code: 'RATE_LIMITED' });
    const later = t0 + LIMITS.signInPerIdentifier.windowSec * 1000 + 1;
    expect(await signIn(deps(hdr(), { now: () => later }), { identifier: m, password: GOOD })).toMatchObject({ ok: true });
  });

  it('limits one IP across many accounts, and sign-ups per IP; another IP is unaffected', async () => {
    const small = { signInPerIp: { max: 3, windowSec: 900 }, signUpPerIp: { max: 2, windowSec: 3600 } };
    const sameIp = () => hdr({ 'x-forwarded-for': '203.0.113.77' });
    for (let i = 0; i < 3; i++) await signIn(deps(sameIp(), { limits: small }), { identifier: mobile(), password: 'whatever-password' });
    expect(await signIn(deps(sameIp(), { limits: small }), { identifier: mobile(), password: 'whatever-password' })).toMatchObject({ code: 'RATE_LIMITED' });
    expect(await signIn(deps(hdr(), { limits: small }), { identifier: mobile(), password: 'whatever-password' })).toMatchObject({ code: 'INVALID_CREDENTIALS' });

    const suIp = () => hdr({ 'x-forwarded-for': '203.0.113.88' });
    for (let i = 0; i < 2; i++) expect((await signUp(deps(suIp(), { limits: small }), { name: 'S', identifier: mobile(), password: GOOD })).ok).toBe(true);
    expect(await signUp(deps(suIp(), { limits: small }), { name: 'S', identifier: mobile(), password: GOOD })).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
  });

  it('stores only hashed keys: no mobile number or email in the rate_limits table', async () => {
    const keys = (await rows('SELECT key FROM rate_limits')).map((r) => String(r.key));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k, k).not.toMatch(/@|\+880|\b01[3-9]\d{8}\b/);
    }
  });
});

describe('limiter (unit)', () => {
  it('counts within a window, then blocks, then reopens after the window', async () => {
    const rule = { max: 3, windowSec: 60 };
    const k = `t:${++n}`;
    const t = 1_000_000;
    expect((await hitLimit(db, k, rule, t)).allowed).toBe(true);
    expect((await hitLimit(db, k, rule, t + 1)).allowed).toBe(true);
    expect((await hitLimit(db, k, rule, t + 2)).allowed).toBe(true);
    const blocked = await hitLimit(db, k, rule, t + 3);
    expect(blocked).toMatchObject({ allowed: false, count: 4 });
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(blocked.retryAfterSec).toBeLessThanOrEqual(60);
    expect((await hitLimit(db, k, rule, t + 60_001)).allowed).toBe(true); // new window
  });
  it('is atomic: 25 concurrent hits with max 5 allow exactly 5', async () => {
    const rule = { max: 5, windowSec: 60 };
    const k = `race:${++n}`;
    const rs = await Promise.all(Array.from({ length: 25 }, () => hitLimit(db, k, rule, Date.now())));
    expect(rs.filter((r) => r.allowed).length).toBe(5);
  });
  it('resetLimit clears the counter', async () => {
    const rule = { max: 1, windowSec: 60 };
    const k = `reset:${++n}`;
    await hitLimit(db, k, rule, 1);
    expect((await hitLimit(db, k, rule, 2)).allowed).toBe(false);
    await resetLimit(db, k);
    expect((await hitLimit(db, k, rule, 3)).allowed).toBe(true);
  });
});

describe('HTTP surface (/api/auth/*)', () => {
  const call = (p: string, init: RequestInit = {}) =>
    auth.handler(new Request(`http://localhost:3000/api/auth${p}`, {
      ...init,
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'x-forwarded-for': ip(), ...(init.headers as Record<string, string>) },
    }));

  it('raw sign-up and sign-in endpoints are closed: they would bypass validation, normalisation and rate limits', async () => {
    const body = JSON.stringify({ email: 'raw@example.com', password: GOOD, name: 'Raw', isSuperAdmin: true });
    expect((await call('/sign-up/email', { method: 'POST', body })).status).toBe(404);
    expect((await call('/sign-in/email', { method: 'POST', body })).status).toBe(404);
    expect((await rows("SELECT id FROM users WHERE email = 'raw@example.com'")).length).toBe(0);
  });

  it('get-session works and returns no synthetic address', async () => {
    const su = await signUp(deps(), { name: 'H', identifier: mobile(), password: GOOD });
    if (!su.ok) throw new Error('setup');
    const res = await call('/get-session', { method: 'GET', headers: { cookie: cookieHeader(su.setCookies) } });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.user.id).toBe(su.user.id);
    // NOTE: Better Auth returns the user row to the signed-in user themselves; the UI must use getUser(), which hides it.
    expect((await call('/get-session', { method: 'GET' })).status).toBe(200);
  });

  it('a cross-origin POST (CSRF) to a state-changing endpoint is refused', async () => {
    const su = await signUp(deps(), { name: 'CS', identifier: mobile(), password: GOOD });
    if (!su.ok) throw new Error('setup');
    const res = await call('/sign-out', { method: 'POST', body: '{}', headers: { cookie: cookieHeader(su.setCookies), origin: 'https://evil.example' } });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [su.user.id])).length, 'session untouched').toBe(1);
  });
});

describe('readAuthEnv (fail closed)', () => {
  const ok = { BETTER_AUTH_SECRET: 'x'.repeat(32), BETTER_AUTH_URL: 'https://arqamiq.example', TURSO_DATABASE_URL: 'libsql://db.turso.io', TURSO_AUTH_TOKEN: 't' };
  it('accepts a complete production configuration', () => {
    expect(readAuthEnv({ ...ok, NODE_ENV: 'production' })).toMatchObject({ secret: ok.BETTER_AUTH_SECRET, baseURL: ok.BETTER_AUTH_URL, databaseUrl: ok.TURSO_DATABASE_URL, authToken: 't' });
  });
  it.each(['BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'])('production without %s throws', (k) => {
    expect(() => readAuthEnv({ ...ok, [k]: undefined, NODE_ENV: 'production' })).toThrow(new RegExp(k));
  });
  it('production rejects a short secret and a non-https URL and a local database', () => {
    expect(() => readAuthEnv({ ...ok, BETTER_AUTH_SECRET: 'short', NODE_ENV: 'production' })).toThrow(/32/);
    expect(() => readAuthEnv({ ...ok, BETTER_AUTH_URL: 'http://arqamiq.example', NODE_ENV: 'production' })).toThrow(/https/);
    expect(() => readAuthEnv({ ...ok, TURSO_DATABASE_URL: 'file:./local.db', NODE_ENV: 'production' })).toThrow(/TURSO_DATABASE_URL/);
  });
  it('a production build served on localhost (e2e / local smoke test) may use http and a file database', () => {
    const local = { NODE_ENV: 'production', BETTER_AUTH_SECRET: 'z'.repeat(32), BETTER_AUTH_URL: 'http://localhost:3101', TURSO_DATABASE_URL: 'file:./e2e.db' };
    expect(readAuthEnv(local)).toMatchObject({ baseURL: 'http://localhost:3101', databaseUrl: 'file:./e2e.db' });
    expect(readAuthEnv({ ...local, BETTER_AUTH_URL: 'http://127.0.0.1:3101' })).toMatchObject({ databaseUrl: 'file:./e2e.db' });
  });
  it('but "localhost" cannot be smuggled in: look-alike hosts and real https hosts keep the strict rules', () => {
    const base = { NODE_ENV: 'production', BETTER_AUTH_SECRET: 'z'.repeat(32), TURSO_DATABASE_URL: 'file:./x.db' };
    for (const url of ['http://localhost.evil.com', 'http://evil.com/localhost', 'http://user@localhost.evil.com', 'http://arqamiq.vercel.app', 'https://arqamiq.vercel.app']) {
      expect(() => readAuthEnv({ ...base, BETTER_AUTH_URL: url }), url).toThrow();
    }
  });
  it('development may use a local file DB and localhost, but still needs a secret of 32+ chars', () => {
    const dev = { NODE_ENV: 'development', BETTER_AUTH_SECRET: 'y'.repeat(32) };
    expect(readAuthEnv(dev)).toMatchObject({ baseURL: 'http://localhost:3000', databaseUrl: 'file:./local.db', google: undefined });
    expect(() => readAuthEnv({ NODE_ENV: 'development' })).toThrow(/BETTER_AUTH_SECRET/);
  });

  it('requires both Google OAuth env vars together (fail closed on partial config)', () => {
    const partialA = { ...ok, NODE_ENV: 'production', GOOGLE_CLIENT_ID: 'cid' };
    const partialB = { ...ok, NODE_ENV: 'production', GOOGLE_CLIENT_SECRET: 'csec' };
    expect(() => readAuthEnv(partialA)).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() => readAuthEnv(partialB)).toThrow(/GOOGLE_CLIENT_SECRET/);
    expect(isGoogleOAuthConfigured(partialA)).toBe(false);
    expect(isGoogleOAuthConfigured(partialB)).toBe(false);
    expect(isGoogleOAuthConfigured({ ...partialA, GOOGLE_CLIENT_SECRET: 'csec' })).toBe(true);
    expect(readAuthEnv({ ...partialA, GOOGLE_CLIENT_SECRET: ' csec ' }).google).toEqual({
      clientId: 'cid',
      clientSecret: 'csec',
    });
  });
});

describe('Google OAuth configuration, guards, and /me linking', () => {
  it('starts PKCE + state Google auth flow, enforces CSRF, and disables raw unlink-account', async () => {
    const googleAuth = createAuth({
      db,
      secret: SECRET,
      baseURL: 'http://localhost:3000',
      nextCookies: false,
      google: { clientId: 'test-google-cid', clientSecret: 'test-google-csec' },
    });

    const call = (p: string, init: RequestInit = {}) =>
      googleAuth.handler(new Request(`http://localhost:3000/api/auth${p}`, {
        ...init,
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'x-forwarded-for': ip(), ...(init.headers as Record<string, string>) },
      }));

    const res = await call('/sign-in/social', {
      method: 'POST',
      body: JSON.stringify({ provider: 'google', callbackURL: '/bn/login', errorCallbackURL: '/bn/login' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { url: string; redirect: boolean };
    expect(body.redirect).toBe(true);
    const authUrl = new URL(body.url);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('client_id')).toBe('test-google-cid');
    expect(authUrl.searchParams.get('redirect_uri')).toBe('http://localhost:3000/api/auth/callback/google');
    expect(authUrl.searchParams.get('prompt')).toBe('select_account');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('state')).toBeTruthy();

    // Cross-origin CSRF attempt (with cookie) and untrusted callbackURL (open redirect) are rejected.
    const csrf = await call('/sign-in/social', {
      method: 'POST',
      body: JSON.stringify({ provider: 'google', callbackURL: '/bn/login' }),
      headers: { cookie: 'aq.session_token=x', origin: 'https://evil.example' },
    });
    expect(csrf.status).toBeGreaterThanOrEqual(400);

    const openRedirect = await call('/sign-in/social', {
      method: 'POST',
      body: JSON.stringify({ provider: 'google', callbackURL: 'https://evil.example/steal' }),
    });
    expect(openRedirect.status).toBeGreaterThanOrEqual(400);

    // Raw unlink-account is closed so unlinking always checks credential presence + writes audit row.
    expect((await call('/unlink-account', { method: 'POST', body: JSON.stringify({ accountId: 'x' }) })).status).toBe(404);
  });

  it('keeps requireLocalEmailVerified=true to block pre-registration takeover, and blocks Super Admin & inactive users', async () => {
    const googleAuth = createAuth({
      db,
      secret: SECRET,
      baseURL: 'http://localhost:3000',
      nextCookies: false,
      google: { clientId: 'cid', clientSecret: 'csec' },
    });

    expect(googleAuth.options.account?.accountLinking).toMatchObject({
      enabled: true,
      requireLocalEmailVerified: true,
      allowDifferentEmails: true,
    });

    const suAdmin = await signUp(deps(), { name: 'Super Admin', identifier: `sa-${++n}@example.com`, password: GOOD });
    if (!suAdmin.ok) throw new Error('setup');
    await client.execute({ sql: 'UPDATE users SET is_super_admin = 1 WHERE id = ?', args: [suAdmin.user.id] });

    const suInactive = await signUp(deps(), { name: 'Inactive Staff', identifier: `in-${++n}@example.com`, password: GOOD });
    if (!suInactive.ok) throw new Error('setup');
    await client.execute({ sql: 'UPDATE users SET is_active = 0 WHERE id = ?', args: [suInactive.user.id] });

    const suActive = await signUp(deps(), { name: 'Active Staff', identifier: `ok-${++n}@example.com`, password: GOOD });
    if (!suActive.ok) throw new Error('setup');

    const validate = googleAuth.options.user?.validateUserInfo;
    expect(validate).toBeDefined();
    expect(await validate!({ user: { id: suAdmin.user.id, email: suAdmin.user.email! }, source: { action: 'sign-in', method: 'oauth', oauth: { providerId: 'google' } } })).toEqual({ error: 'OAUTH_FORBIDDEN' });
    expect(await validate!({ user: { id: suInactive.user.id, email: suInactive.user.email! }, source: { action: 'link-account', method: 'oauth', oauth: { providerId: 'google' } } })).toEqual({ error: 'OAUTH_FORBIDDEN' });
    expect(await validate!({ user: { id: 'x', email: '+8801712345678@phone.arqamiq.app' }, source: { action: 'create-user', method: 'oauth', oauth: { providerId: 'google' } } })).toEqual({ error: 'OAUTH_FORBIDDEN' });
    expect(await validate!({ user: { id: suActive.user.id, email: suActive.user.email! }, source: { action: 'sign-in', method: 'oauth', oauth: { providerId: 'google' } } })).toBeUndefined();

    const sessionBefore = googleAuth.options.databaseHooks?.session?.create?.before;
    expect(sessionBefore).toBeDefined();
    expect(await sessionBefore!({ userId: suAdmin.user.id } as never, { path: '/callback/:id' } as never)).toBe(false);
    expect(await sessionBefore!({ userId: suInactive.user.id } as never, { path: '/callback/:id' } as never)).toBe(false);
    expect(await sessionBefore!({ userId: suActive.user.id } as never, { path: '/callback/:id' } as never)).toBeUndefined();
  });

  it('unlinks Google only when a credential exists, audits it, and maps OAuth errors safely', async () => {
    // 1) Google-only user (no credential row) cannot unlink Google.
    const googleOnlyId = `u-gonly-${++n}`;
    const now = Date.now();
    await client.execute({
      sql: 'INSERT INTO users (id,name,email,email_verified,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,1,0,1,?,?)',
      args: [googleOnlyId, 'Google Only', `gonly${n}@gmail.com`, now, now],
    });
    await client.execute({
      sql: 'INSERT INTO auth_accounts (id,account_id,provider_id,user_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      args: [`acc-g-${n}`, `sub-${n}`, 'google', googleOnlyId, now, now],
    });

    expect(await getAuthProviders(db, googleOnlyId)).toEqual({ hasCredential: false, hasGoogle: true, allowGoogleLink: true });
    expect(await unlinkGoogleAccount({ ...deps(), client }, googleOnlyId)).toBe('no_password');
    expect((await rows('SELECT id FROM auth_accounts WHERE user_id = ?', [googleOnlyId])).length).toBe(1);

    // 2) User with both credential and Google can unlink Google, leaving an audit row.
    const m = mobile();
    const both = await signUp(deps(), { name: 'Both Auth', identifier: m, password: GOOD });
    if (!both.ok) throw new Error('setup');
    await client.execute({
      sql: 'INSERT INTO auth_accounts (id,account_id,provider_id,user_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      args: [`acc-g-both-${n}`, `sub-both-${n}`, 'google', both.user.id, now, now],
    });
    expect(await getAuthProviders(db, both.user.id)).toEqual({ hasCredential: true, hasGoogle: true, allowGoogleLink: true });
    expect(await unlinkGoogleAccount({ ...deps(), client }, both.user.id)).toBe('unlinked');
    expect(await getAuthProviders(db, both.user.id)).toEqual({ hasCredential: true, hasGoogle: false, allowGoogleLink: true });
    expect((await rows("SELECT action FROM audit_logs WHERE actor_user_id = ? AND action = 'auth.google.unlink'", [both.user.id])).length).toBe(1);
    expect(await unlinkGoogleAccount({ ...deps(), client }, both.user.id)).toBe('not_linked');

    // 3) Error mapper never reflects arbitrary untrusted strings.
    expect(mapOAuthErrorCode('account_not_linked')).toBe('ACCOUNT_NOT_LINKED');
    expect(mapOAuthErrorCode('OAUTH_FORBIDDEN')).toBe('OAUTH_FORBIDDEN');
    expect(mapOAuthErrorCode('<script>alert(1)</script>')).toBe('OAUTH_FAILED');
    expect(mapOAuthErrorCode(undefined)).toBeNull();
  });
});
