/**
 * P13-S07 Local Capacity & Bounded-Work Drills (D20 / D21):
 * - High-volume tenant: 10,000 posted entries (20,000 journal lines), 500 receipts, 200 donors
 * - Verifies 1-month cashbook, fund, head, pnl, position & Excel export stay within D20 (< 2000 ms)
 * - Verifies 366-day custom range limit (`rangeTooLong`)
 * - Verifies 100-tenant integrity scan & cursor-based resume under time budget
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { beginWrite } from '@/db/pragmas';
import { resolveCtx, type Ctx } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { buildReportWorkbookBuffer } from '@/lib/xlsx/report-xlsx';
import { runIntegrityChecks } from '@/server/admin/integrity';
import { loadReportsWorkspace } from './reports';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let adminCtx: Ctx;
let tenantId: string;

const NOW = new Date('2026-06-15T12:00:00Z');
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-cap-'));
  client = createClient({ url: `file:${path.join(dir, 'cap.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  await exec('INSERT INTO users (id,name,mobile,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,0,1,?,?)', [
    'u-cap-adm', 'Capacity Admin', '+8801711999001', 'cap-adm@test.local', ts, ts,
  ]);
  tenantId = 'ten-cap-001';
  await exec('INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
    tenantId, 'cap-org', 'Capacity Org', 'ক্যাপাসিটি', '+8801700000001', 'Dhaka', 'active', 'u-cap-adm', ts, ts,
  ]);
  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [
    'mem-cap-001', tenantId, 'u-cap-adm', 'inst_admin', 'active', ts, ts,
  ]);
  await seedTenant(db, tenantId);

  const [gf] = (await exec("SELECT id FROM funds WHERE tenant_id = ? AND code = 'GF'", [tenantId])).rows;
  const [incHead] = (await exec("SELECT id FROM heads WHERE tenant_id = ? AND kind = 'income' LIMIT 1", [tenantId])).rows;
  const [expHead] = (await exec("SELECT id FROM heads WHERE tenant_id = ? AND kind = 'expense' LIMIT 1", [tenantId])).rows;
  const [cashPm] = (await exec("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash' LIMIT 1", [tenantId])).rows;

  const gfId = String(gf!.id);
  const incHeadId = String(incHead!.id);
  const expHeadId = String(expHead!.id);
  const cashPmId = String(cashPm!.id);

  // Create ledger accounts
  await exec(
    `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,payment_method_id,key,name,balance,created_at)
     VALUES ('la-cap-cash',?,?,'asset_cash',?,?,'GF Cash',0,?)`,
    [tenantId, gfId, cashPmId, `${gfId}:asset_cash:${cashPmId}`, ts],
  );
  await exec(
    `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,key,name,balance,created_at)
     VALUES ('la-cap-inc',?,?,'income',?,?,'Donation',0,?),
            ('la-cap-exp',?,?,'expense',?,?,'Expense',0,?)`,
    [tenantId, gfId, incHeadId, `${gfId}:income:${incHeadId}`, ts, tenantId, gfId, expHeadId, `${gfId}:expense:${expHeadId}`, ts],
  );

  // Seed 200 donors + 10,000 entries + 20,000 journal lines + 500 receipts using multi-row INSERTs inside one write tx
  const tx = await beginWrite(client);
  const txExec = (sql: string, args: unknown[] = []) => tx.execute({ sql, args: args as never });
  try {
    {
      const ph = Array.from({ length: 200 }, () => '(?,?,?,?,?,1,?,?,?)').join(',');
      const args: unknown[] = [];
      for (let d = 1; d <= 200; d++) {
        args.push(`dn-cap-${String(d).padStart(4, '0')}`, tenantId, `D-${String(d).padStart(4, '0')}`, `Donor ${d}`, `+8801712${String(100000 + d)}`, 'u-cap-adm', ts, ts);
      }
      await txExec(`INSERT INTO donors (id,tenant_id,donor_code,name,mobile,is_active,created_by,created_at,updated_at) VALUES ${ph}`, args);
    }

    let netCash = 0;
    let incTotal = 0;
    let expTotal = 0;
    const BATCH = 200;
    for (let start = 1; start <= 10_000; start += BATCH) {
      const end = Math.min(10_000, start + BATCH - 1);
      const count = end - start + 1;
      const ePh = Array.from({ length: count }, () => "(?,?,?,'draft',?,2026,?,?,?,?,?,0,?,?,?,?)").join(',');
      const lPh = Array.from({ length: count * 2 }, () => '(?,?,?,?,?,?,?,?,?)').join(',');
      const eArgs: unknown[] = [];
      const lArgs: unknown[] = [];

      for (let i = start; i <= end; i++) {
        const isIncome = i % 3 !== 0; // ~6,667 income, ~3,333 expense -> net positive cash
        const month = ((i - 1) % 12) + 1;
        const day = ((i - 1) % 28) + 1;
        const entryDate = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const amount = isIncome ? 10_000 : 5_000;
        const eid = `je-cap-${String(i).padStart(5, '0')}`;
        const donorId = isIncome ? `dn-cap-${String(((i - 1) % 200) + 1).padStart(4, '0')}` : null;

        eArgs.push(
          eid, tenantId, isIncome ? 'income' : 'expense', entryDate, gfId,
          isIncome ? incHeadId : expHeadId, donorId, cashPmId, amount,
          `cap-k-${i}`, 'u-cap-adm', 'u-cap-adm', ts,
        );

        if (isIncome) {
          netCash += amount;
          incTotal -= amount;
          lArgs.push(
            `jl-${i}-1`, tenantId, eid, 1, 'la-cap-cash', gfId, null, amount, 0,
            `jl-${i}-2`, tenantId, eid, 2, 'la-cap-inc', gfId, incHeadId, 0, amount,
          );
        } else {
          netCash -= amount;
          expTotal += amount;
          lArgs.push(
            `jl-${i}-1`, tenantId, eid, 1, 'la-cap-exp', gfId, expHeadId, amount, 0,
            `jl-${i}-2`, tenantId, eid, 2, 'la-cap-cash', gfId, null, 0, amount,
          );
        }
      }

      await txExec(
        `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,donor_id,payment_method_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES ${ePh}`,
        eArgs,
      );
      await txExec(
        `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES ${lPh}`,
        lArgs,
      );
    }

    for (let start = 1; start <= 500; start += 250) {
      const end = Math.min(500, start + 249);
      const count = end - start + 1;
      const rPh = Array.from({ length: count }, () => '(?,?,?,2026,?,?,?,?,?)').join(',');
      const rArgs: unknown[] = [];
      for (let i = start; i <= end; i++) {
        const eid = `je-cap-${String(i).padStart(5, '0')}`;
        const donorId = i % 3 !== 0 ? `dn-cap-${String(((i - 1) % 200) + 1).padStart(4, '0')}` : null;
        rArgs.push(
          `rc-cap-${String(i).padStart(4, '0')}`, tenantId, eid, i,
          `AQ-2026-${String(i).padStart(6, '0')}`, donorId, `tok_cap_${String(i).padStart(18, '0')}`, ts,
        );
      }
      await txExec(
        `INSERT INTO receipts (id,tenant_id,entry_id,year,seq,receipt_no,donor_id,share_token,issued_at) VALUES ${rPh}`,
        rArgs,
      );
    }

    for (let start = 1; start <= 10_000; start += 1000) {
      const end = start + 999;
      await txExec(
        "UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE tenant_id = ? AND id >= ? AND id <= ?",
        [ts, tenantId, `je-cap-${String(start).padStart(5, '0')}`, `je-cap-${String(end).padStart(5, '0')}`],
      );
    }
    await txExec("INSERT INTO receipt_sequences (tenant_id, year, last_no) VALUES (?, 2026, 500)", [tenantId]);
    expect(netCash + incTotal + expTotal).toBe(0);
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  } finally {
    tx.close();
  }

  adminCtx = (await resolveCtx(db, { id: 'u-cap-adm', name: 'Capacity Admin', mobile: '+8801711999001', email: null, locale: 'bn' }, 'cap-org'))!;
}, 120_000);

afterAll(async () => {
  client.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows file handle release
  }
});

describe('P13-S07 D20 capacity & report bounds', () => {
  it('loads 1-month reports and builds Excel export on a 10,000-entry tenant within < 2000ms', async () => {
    const startMem = process.memoryUsage().heapUsed;
    const timings: Record<string, number> = {};

    for (const report of ['cashbook', 'fund', 'head', 'pnl', 'position'] as const) {
      const t0 = performance.now();
      const res = await loadReportsWorkspace(
        adminCtx,
        { db, client },
        { report, range: 'month', locale: 'bn' },
        NOW,
      );
      const elapsed = Math.round(performance.now() - t0);
      timings[report] = elapsed;
      expect(res.ok, `${report} ok`).toBe(true);
      expect(elapsed, `${report} duration < 2000ms`).toBeLessThan(2000);
      if (res.ok && res.data.payload.kind === 'cashbook') {
        expect(res.data.payload.data.entries.length).toBeGreaterThan(800);
      }
    }

    const cbRes = await loadReportsWorkspace(adminCtx, { db, client }, { report: 'cashbook', range: 'month', locale: 'bn' }, NOW);
    expect(cbRes.ok).toBe(true);
    if (cbRes.ok) {
      const tx0 = performance.now();
      const buf = await buildReportWorkbookBuffer(cbRes.data, { locale: 'bn', institutionName: 'ক্যাপাসিটি' });
      const xlsxMs = Math.round(performance.now() - tx0);
      timings.xlsx = xlsxMs;
      expect(buf.subarray(0, 2).toString('ascii')).toBe('PK');
      expect(xlsxMs).toBeLessThan(2000);
    }

    const heapDeltaMb = Math.round(((process.memoryUsage().heapUsed - startMem) / (1024 * 1024)) * 10) / 10;
    console.info({ action: 'capacity.benchmark', entries: 10_000, timingsMs: timings, heapDeltaMb });
  });

  it('rejects custom date spans over 366 days with rangeTooLong while allowing 366-day leap years', async () => {
    const tooLong = await loadReportsWorkspace(
      adminCtx,
      { db, client },
      { report: 'cashbook', range: 'custom', dateFrom: '2026-01-01', dateTo: '2027-01-02' },
      NOW,
    );
    expect(tooLong).toEqual({
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: { dateTo: ['rangeTooLong'] },
    });

    const leapYearOk = await loadReportsWorkspace(
      adminCtx,
      { db, client },
      { report: 'fund', range: 'custom', dateFrom: '2024-01-01', dateTo: '2024-12-31' },
      NOW,
    );
    expect(leapYearOk.ok).toBe(true);
  });

  it('scans 100 tenants cleanly and resumes cursor-bounded runs without skipping tenants', async () => {
    const cap100Dir = mkdtempSync(path.join(tmpdir(), 'aq-cap100-'));
    const cap100Client = createClient({ url: `file:${path.join(cap100Dir, 'cap100.db').replace(/\\/g, '/')}` });
    try {
      await migrateDb(cap100Client);
      const cap100Db = drizzle(cap100Client, { schema });
      const ts = Date.now();
      await cap100Client.execute({
        sql: 'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
        args: ['u-c100', 'Owner', 'c100@test.local', ts, ts],
      });
      const tPh = Array.from({ length: 100 }, () => '(?,?,?,?,?,?,?,?,?)').join(',');
      const tArgs: unknown[] = [];
      for (let i = 1; i <= 100; i++) {
        const id = `t-cap-${String(i).padStart(3, '0')}`;
        tArgs.push(id, id, `Org ${i}`, '+8801700000000', 'Dhaka', 'active', 'u-c100', ts, ts);
      }
      await cap100Client.execute({
        sql: `INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES ${tPh}`,
        args: tArgs as never,
      });

      const t0 = performance.now();
      const full = await runIntegrityChecks({ db: cap100Db, client: cap100Client }, { now: NOW, tenantBatchSize: 50 });
      const fullMs = Math.round(performance.now() - t0);
      expect(full).toMatchObject({ scannedTenants: 100, alertsCreated: 0, completed: true, nextCursor: null });
      expect(fullMs).toBeLessThan(2000);

      // Force time budget stop after 1 batch of 25, then resume via nextCursor
      let cursor: string | null = null;
      let totalScanned = 0;
      let slices = 0;
      do {
        const part = await runIntegrityChecks(
          { db: cap100Db, client: cap100Client },
          { now: NOW, tenantBatchSize: 25, startAfterCursor: cursor, maxDurationMs: 0 },
        );
        totalScanned += part.scannedTenants;
        cursor = part.nextCursor;
        slices += 1;
        if (slices < 4) expect(part.completed).toBe(false);
        else expect(part.completed).toBe(true);
      } while (cursor !== null);
      expect(slices).toBe(4);
      expect(totalScanned).toBe(100);
    } finally {
      cap100Client.close();
      try {
        rmSync(cap100Dir, { recursive: true, force: true });
      } catch {
        // ignore Windows handle release
      }
    }
  });
});
