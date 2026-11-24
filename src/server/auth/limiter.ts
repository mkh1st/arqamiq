import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import type * as schema from '@/db/schema';
import { ulid } from '@/lib/ulid';

type Db = LibSQLDatabase<typeof schema>;

export interface Rule {
  max: number;
  windowSec: number;
}
export interface HitResult {
  allowed: boolean;
  count: number;
  retryAfterSec: number;
}

/**
 * Fixed-window counter in ONE atomic SQL statement, so concurrent serverless instances cannot
 * both slip under the limit. Attempt number `max` is still allowed; `max + 1` is the first refusal.
 */
export async function hitLimit(db: Db, key: string, rule: Rule, nowMs: number = Date.now()): Promise<HitResult> {
  const windowMs = rule.windowSec * 1000;
  const rows = await db.all<{ count: number; last_request: number }>(sql`
    INSERT INTO rate_limits (id, key, count, last_request) VALUES (${ulid()}, ${key}, 1, ${nowMs})
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN ${nowMs} - last_request >= ${windowMs} THEN 1 ELSE count + 1 END,
      last_request = CASE WHEN ${nowMs} - last_request >= ${windowMs} THEN ${nowMs} ELSE last_request END
    RETURNING count, last_request`);
  const row = rows[0] as unknown as { count: number; last_request: number } | unknown[];
  const [count, lastRequest] = Array.isArray(row) ? (row as number[]) : [row!.count, row!.last_request];
  const retryAfterSec = Math.max(1, Math.ceil((Number(lastRequest) + windowMs - nowMs) / 1000));
  return { allowed: Number(count) <= rule.max, count: Number(count), retryAfterSec };
}

export async function resetLimit(db: Db, key: string): Promise<void> {
  await db.run(sql`DELETE FROM rate_limits WHERE key = ${key}`);
}

/**
 * Keys never contain a mobile number, e-mail or IP in clear. HMAC with the server secret (not a plain
 * hash): a leaked table cannot be reversed by trying all 10^9 Bangladeshi numbers.
 */
export const limitKey = (secret: string, scope: string, value: string): string =>
  `${scope}:${createHmac('sha256', secret).update(value).digest('hex').slice(0, 32)}`;
