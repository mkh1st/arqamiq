import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import type { Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { createDbClient } from '@/db/client';
import * as schema from '@/db/schema';
import { ulid } from '@/lib/ulid';

type Db = LibSQLDatabase<typeof schema>;

export interface AuthEnv {
  secret: string;
  baseURL: string;
  databaseUrl: string;
  authToken: string | undefined;
}

/**
 * Reads and validates auth configuration. Fails CLOSED: in production a missing or weak value throws
 * instead of falling back to a default. Called lazily (first request), so `next build` needs no secrets.
 */
export function readAuthEnv(env: Record<string, string | undefined>): AuthEnv {
  const prod = env.NODE_ENV === 'production';

  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required');
  if (secret.length < 32) throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');

  const baseURL = env.BETTER_AUTH_URL ?? (prod ? undefined : 'http://localhost:3000');
  if (!baseURL) throw new Error('BETTER_AUTH_URL is required in production');
  let host: string;
  try {
    host = new URL(baseURL).hostname; // the real host: "localhost.evil.com" and "user@host" tricks do not count as local
  } catch {
    throw new Error('BETTER_AUTH_URL is not a valid URL');
  }
  // A production build that is served on this very machine (end-to-end tests, local smoke test) is not a deployment.
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (prod && !local && !baseURL.startsWith('https://')) throw new Error('BETTER_AUTH_URL must be https in production');

  const databaseUrl = env.TURSO_DATABASE_URL ?? (prod ? undefined : 'file:./local.db');
  if (!databaseUrl) throw new Error('TURSO_DATABASE_URL is required in production');
  if (prod && !local && databaseUrl.startsWith('file:')) throw new Error('TURSO_DATABASE_URL must be a remote Turso URL in production');

  const authToken = env.TURSO_AUTH_TOKEN;
  if (prod && !local && !authToken) throw new Error('TURSO_AUTH_TOKEN is required in production');

  return { secret, baseURL, databaseUrl, authToken };
}

export interface CreateAuthOptions {
  db: Db;
  secret: string;
  baseURL: string;
  /** true in the app (cookies are set through next/headers); false in tests, which read Set-Cookie from the result. */
  nextCookies?: boolean;
}

export function createAuth({ db, secret, baseURL, nextCookies: useNextCookies = true }: CreateAuthOptions) {
  return betterAuth({
    appName: 'ArqamiQ',
    secret,
    baseURL,
    trustedOrigins: [baseURL],
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.authAccounts,
        verification: schema.verifications,
        rateLimit: schema.rateLimits,
      },
    }),
    user: {
      additionalFields: {
        // Derived server-side from the identifier typed in the form; never trusted from a client body.
        mobile: { type: 'string', required: false, input: true },
        // Privilege flags: can never be set through any sign-up input.
        isSuperAdmin: { type: 'boolean', required: false, defaultValue: false, input: false },
        isActive: { type: 'boolean', required: false, defaultValue: true, input: false },
        mustChangePassword: { type: 'boolean', required: false, defaultValue: false, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      maxPasswordLength: 128,
      autoSignIn: true,
      requireEmailVerification: false, // no e-mail delivery yet; invites must not trust unverified e-mails (P5-S02)
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false }, // every request checks the DB: logout and deactivation take effect immediately
    },
    advanced: {
      // Better Auth silently turns the origin (CSRF) check OFF when NODE_ENV=test. Pin both checks ON so
      // protection never depends on an environment variable and tests exercise the real thing.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      cookiePrefix: 'aq',
      useSecureCookies: baseURL.startsWith('https://'),
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      database: { generateId: () => ulid() },
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },
    // The raw HTTP sign-up/sign-in routes would skip our validation, mobile normalisation and rate limits.
    // Sign-up and sign-in only happen through src/server/auth/service.ts (server actions).
    disabledPaths: ['/sign-up/email', '/sign-in/email', '/change-password'],
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 60 },
    plugins: useNextCookies ? [nextCookies()] : [],
  });
}

export type Auth = ReturnType<typeof createAuth>;

// One instance per server process (survives dev hot reloads).
const g = globalThis as unknown as { __aqAuth?: Auth; __aqDb?: Db; __aqClient?: Client };

/** Lazy singleton for the running app. Throws (fail closed) when the environment is incomplete. */
export function getAuth(): { auth: Auth; db: Db; client: Client } {
  if (!g.__aqAuth || !g.__aqDb || !g.__aqClient) {
    const env = readAuthEnv(process.env);
    const client = createDbClient({ url: env.databaseUrl, authToken: env.authToken });
    const db = drizzle(client, { schema });
    g.__aqClient = client;
    g.__aqDb = db;
    g.__aqAuth = createAuth({ db, secret: env.secret, baseURL: env.baseURL });
  }
  return { auth: g.__aqAuth, db: g.__aqDb, client: g.__aqClient };
}
