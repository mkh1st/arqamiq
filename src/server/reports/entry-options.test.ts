/**
 * Integration tests for P4-S02 entry form loader (collector scope isolation, recent-first ordering,
 * fund-scoped heads, date bounds, voucher threshold) and pure client entry helpers (no float parsing).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAmountSafe, filterHeadsForFund, filterSubtypesForHead } from '@/components/entry/entry-helpers';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { postEntry } from '@/server/ledger/post';
import { getEntryFormOptions } from './entry-options';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let adminCtx: Ctx;
let collectorCtx: Ctx;
let tenantId: string;
let cashId: string;
let gfId: string;
let mfId: string;
let donHeadId: string;
let officeHeadId: string;

const NOW = new Date('2026-11-26T20:00:00Z'); // 2026-11-27 02:00 Asia/Dhaka

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-entry-opts-'));
  client = createClient({ url: `file:${path.join(dir, 'eo.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  tenantId = 'ten-eo-1';
  const adminUser: CtxUser = { id: 'u-eo-adm', name: 'Admin', mobile: null, email: 'adm@x.com', locale: 'bn' };
  const collUser: CtxUser = { id: 'u-eo-col', name: 'Collector', mobile: null, email: 'col@x.com', locale: 'bn' };
  await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?),(?,?,?,0,1,?,?)', [
    adminUser.id, adminUser.name, adminUser.email, ts, ts,
    collUser.id, collUser.name, collUser.email, ts, ts,
  ]);
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [
    tenantId, 'eo-inst', 'EO Inst', '+8801700000000', 'Dhaka', 'active', adminUser.id, ts, ts,
  ]);
  await seedTenant(db, tenantId);
  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?)', [
    'm-eo-adm', tenantId, adminUser.id, 'inst_admin', 'active', ts, ts,
    'm-eo-col', tenantId, collUser.id, 'collector', 'active', ts, ts,
  ]);

  const fs = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  gfId = String(fs.find((f) => f.code === 'GF')!.id);
  mfId = String(fs.find((f) => f.code === 'MF')!.id);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  cashId = String(cash!.id);

  const hs = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  donHeadId = String(hs.find((h) => h.code === 'DONATION')!.id);
  officeHeadId = String(hs.find((h) => h.code === 'OFFICE_INCOME')!.id);

  // Restrict collector strictly to OFFICE_INCOME head (cannot see DONATION or any expense head)
  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [tenantId, 'm-eo-col', officeHeadId]);

  adminCtx = (await resolveCtx(db, adminUser, 'eo-inst'))!;
  collectorCtx = (await resolveCtx(db, collUser, 'eo-inst'))!;
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* temp */
  }
});

describe('getEntryFormOptions()', () => {
  it('enforces collector scope & date lock on server, excludes system heads, and orders recent heads first', async () => {
    // Collector before posting
    const collOpts = await getEntryFormOptions(collectorCtx, { db, client }, 'bn', NOW);
    expect(collOpts.isCollector).toBe(true);
    expect(collOpts.canExpense).toBe(false);
    expect(collOpts.today).toBe('2026-11-27'); // Dhaka date at 20:00Z
    expect(collOpts.minDate).toBe('2026-11-27'); // collector locked to today
    expect(collOpts.heads.every((h) => h.kind === 'income')).toBe(true);
    expect(collOpts.heads.map((h) => h.id)).toEqual([officeHeadId]);
    expect(collOpts.funds[0]?.code).toBe('GF'); // GF preselected first

    // Post an entry with OFFICE_INCOME as admin -> puts OFFICE_INCOME ahead of DONATION for admin
    const posted = await postEntry(
      adminCtx,
      { db, client },
      { type: 'income', fundId: gfId, headId: officeHeadId, paymentMethodId: cashId, amount: 25_000, idempotencyKey: 'eo-recent-123456' },
      { now: NOW },
    );
    expect(posted.ok).toBe(true);

    const admOpts = await getEntryFormOptions(adminCtx, { db, client }, 'en', NOW);
    expect(admOpts.canExpense).toBe(true);
    expect(admOpts.today).toBe('2026-11-27');
    expect(admOpts.minDate).toBe('2026-11-20'); // 7 days backdate default
    expect(admOpts.voucherRequiredAbove).toBe(100_000);
    expect(admOpts.heads.some((h) => h.code === 'GOODS_GAIN')).toBe(false);
    expect(admOpts.heads.some((h) => h.id === donHeadId)).toBe(true);
    const incomeHeads = filterHeadsForFund(admOpts.heads, 'income', mfId);
    expect(incomeHeads[0]?.id).toBe(officeHeadId); // recent-first!
    expect(filterSubtypesForHead(admOpts.subtypes, donHeadId).length).toBeGreaterThan(0);
  });
});

describe('parseAmountSafe()', () => {
  it('parses Bangla and ASCII digits into exact poisha with zero floats', () => {
    expect(parseAmountSafe('')).toEqual({ poisha: null, error: null });
    expect(parseAmountSafe('১২৫০.৫০')).toEqual({ poisha: 125_050, error: null });
    expect(parseAmountSafe('1,250.5')).toEqual({ poisha: 125_050, error: null });
    expect(parseAmountSafe('0')).toEqual({ poisha: null, error: 'mustBePositive' });
    expect(parseAmountSafe('10.123')).toEqual({ poisha: null, error: 'tooManyDecimals' });
    expect(parseAmountSafe('abc')).toEqual({ poisha: null, error: 'invalid' });
  });
});
