/**
 * Integration tests for P4-S04 `listTransactions()`:
 * - Keyset cursor pagination across 25 entries (no gaps, no duplicates)
 * - Collector permission filter in SQL query itself (sees own entries only, never other staff entries)
 * - Fund, head, type, dateFrom/dateTo filters
 * - Per-row `canReverse` accuracy for admin, cashier (own today vs yesterday/other), collector, and already reversed
 * - Tenant isolation (tenant B sees zero tenant A rows)
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { assignBook, createBook, readRegister } from '@/server/receipt-books/service';
import { postEntry } from './post';
import { reverseEntry } from './reverse';
import { getTransactionFilterOptions, listTransactions } from './transactions';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let adminA: Ctx;
let cashierA: Ctx;
let collectorA: Ctx;
let adminB: Ctx;

let gfId: string;
let mfId: string;
let donHeadId: string;
let salaryHeadId: string;
let cashId: string;

const DAY1 = new Date('2026-11-26T10:00:00Z'); // 2026-11-26 Dhaka
const DAY2 = new Date('2026-11-27T10:00:00Z'); // 2026-11-27 Dhaka
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

let adminDay1Id = '';
let cashierDay1Id = '';
let cashierDay2Id = '';
let collectorDay2Id = '';

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-tx-'));
  client = createClient({ url: `file:${path.join(dir, 't.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  const mkUser = async (id: string, name: string): Promise<CtxUser> => {
    await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)', [
      id, name, `${id}@x.com`, ts, ts,
    ]);
    return { id, name, mobile: null, email: `${id}@x.com`, locale: 'bn' };
  };

  const uAdmA = await mkUser('utx-adm-a', 'Admin A');
  const uCshA = await mkUser('utx-csh-a', 'Cashier A');
  const uColA = await mkUser('utx-col-a', 'Collector A');
  const uAdmB = await mkUser('utx-adm-b', 'Admin B');

  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)', [
    'ten-tx-a', 'tx-a', 'Tx Org A', '+8801700000001', 'Dhaka', 'active', uAdmA.id, ts, ts,
    'ten-tx-b', 'tx-b', 'Tx Org B', '+8801700000002', 'Dhaka', 'active', uAdmB.id, ts, ts,
  ]);
  await seedTenant(db, 'ten-tx-a');
  await seedTenant(db, 'ten-tx-b');

  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)', [
    'mtx-a1', 'ten-tx-a', uAdmA.id, 'inst_admin', 'active', ts, ts,
    'mtx-a2', 'ten-tx-a', uCshA.id, 'cashier', 'active', ts, ts,
    'mtx-a3', 'ten-tx-a', uColA.id, 'collector', 'active', ts, ts,
    'mtx-b1', 'ten-tx-b', uAdmB.id, 'inst_admin', 'active', ts, ts,
  ]);

  const fRows = await rows("SELECT id, code FROM funds WHERE tenant_id = 'ten-tx-a'");
  gfId = String(fRows.find((f) => f.code === 'GF')!.id);
  mfId = String(fRows.find((f) => f.code === 'MF')!.id);
  const hRows = await rows("SELECT id, code FROM heads WHERE tenant_id = 'ten-tx-a'");
  donHeadId = String(hRows.find((h) => h.code === 'DONATION')!.id);
  salaryHeadId = String(hRows.find((h) => h.code === 'SALARY')!.id);
  const [pm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = 'ten-tx-a' AND type = 'cash'");
  cashId = String(pm!.id);

  await exec('INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)', ['ten-tx-a', 'mtx-a3', donHeadId]);

  adminA = (await resolveCtx(db, uAdmA, 'tx-a'))!;
  cashierA = (await resolveCtx(db, uCshA, 'tx-a'))!;
  collectorA = (await resolveCtx(db, uColA, 'tx-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'tx-b'))!;

  await exec('INSERT INTO donors (id,tenant_id,donor_code,name,name_bn,mobile,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [
    'tx-search-donor', 'ten-tx-a', 'TX-D01', 'Farida Rahman', 'ফরিদা রহমান', '+8801712345678', uAdmA.id, ts, ts,
  ]);
  await createBook(adminA, { db, client }, { bookNumber: 'BK-79', pageFrom: 1, pageTo: 100 });
  const bk79 = (await readRegister(adminA, { db, client })).books.find((b) => b.bookNumber === 'BK-79')!;
  await assignBook(adminA, { db, client }, { bookId: bk79.id, membershipId: adminA.membership.id });

  // Seed 25 entries across DAY1 and DAY2
  const rAdm1 = await postEntry(adminA, { db, client }, {
    type: 'income', fundId: gfId, headId: donHeadId, paymentMethodId: cashId, amount: 100_000,
    entryDate: '2026-11-26', idempotencyKey: 'tx-adm-d1-123456',
    donorId: 'tx-search-donor', slipNumber: '42',
  }, { now: DAY1 });
  if (!rAdm1.ok) throw new Error('rAdm1 failed');
  adminDay1Id = rAdm1.data.entry.id;

  const rCsh1 = await postEntry(cashierA, { db, client }, { type: 'expense', fundId: gfId, headId: salaryHeadId, paymentMethodId: cashId, amount: 20_000, entryDate: '2026-11-26', idempotencyKey: 'tx-csh-d1-123456' }, { now: DAY1 });
  if (!rCsh1.ok) throw new Error('rCsh1 failed');
  cashierDay1Id = rCsh1.data.entry.id;

  const rCsh2 = await postEntry(cashierA, { db, client }, { type: 'income', fundId: mfId, headId: donHeadId, paymentMethodId: cashId, amount: 30_000, entryDate: '2026-11-27', idempotencyKey: 'tx-csh-d2-123456' }, { now: DAY2 });
  if (!rCsh2.ok) throw new Error('rCsh2 failed');
  cashierDay2Id = rCsh2.data.entry.id;

  const rCol2 = await postEntry(collectorA, { db, client }, { type: 'income', fundId: gfId, headId: donHeadId, paymentMethodId: cashId, amount: 15_000, entryDate: '2026-11-27', idempotencyKey: 'tx-col-d2-123456' }, { now: DAY2 });
  if (!rCol2.ok) throw new Error('rCol2 failed');
  collectorDay2Id = rCol2.data.entry.id;

  // 21 more entries from admin on DAY2 to verify pagination (> 20 limit)
  for (let i = 1; i <= 21; i++) {
    const res = await postEntry(
      adminA,
      { db, client },
      {
        type: 'income',
        fundId: gfId,
        headId: donHeadId,
        paymentMethodId: cashId,
        amount: 1_000 * i,
        entryDate: '2026-11-27',
        idempotencyKey: `tx-bulk-${i}-1234567`,
      },
      { now: new Date(DAY2.getTime() + i * 1_000) },
    );
    if (!res.ok) throw new Error(`bulk ${i} failed`);
  }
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

describe('listTransactions()', () => {
  it('finds bilingual donor names, normalized mobile numbers, book/page numbers, and receipt numbers within scope', async () => {
    const [receipt] = await rows('SELECT receipt_no FROM receipts WHERE entry_id = ?', [adminDay1Id]);
    for (const search of ['farida', 'ফরিদা', '০১৭১২৩৪৫৬৭৮', '42', '৪২', 'BK-79', 'bk-79', '৭৯', String(receipt!.receipt_no)]) {
      const result = await listTransactions(adminA, { db, client }, { search }, DAY2);
      expect(result.ok && result.data.items.map((item) => item.id)).toEqual([adminDay1Id]);
      if (result.ok) {
        expect(result.data.items[0]!.slipNumber).toBe('42');
        expect(result.data.items[0]!.receiptBookNumber).toBe('BK-79');
      }
      for (const actor of [adminB, collectorA]) {
        const denied = await listTransactions(actor, { db, client }, { search }, DAY2);
        expect(denied.ok && denied.data.items).toEqual([]);
      }
    }
    const literal = await listTransactions(adminA, { db, client }, { search: '%' }, DAY2);
    expect(literal.ok && literal.data.items).toEqual([]);
  });

  it('keyset-paginates all 25 rows cleanly with zero duplicates or skips, isolated per tenant', async () => {
    const page1 = await listTransactions(adminA, { db, client }, { limit: 15 }, DAY2);
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.data.items).toHaveLength(15);
    expect(page1.data.hasMore).toBe(true);
    expect(page1.data.nextCursor).not.toBeNull();

    const page2 = await listTransactions(adminA, { db, client }, { limit: 15, cursor: page1.data.nextCursor }, DAY2);
    expect(page2.ok).toBe(true);
    if (!page2.ok) return;
    expect(page2.data.items).toHaveLength(10);
    expect(page2.data.hasMore).toBe(false);
    expect(page2.data.nextCursor).toBeNull();

    const allIds = [...page1.data.items, ...page2.data.items].map((i) => i.id);
    expect(new Set(allIds).size).toBe(25);

    // Tenant B sees 0 rows of Tenant A
    const resB = await listTransactions(adminB, { db, client }, {}, DAY2);
    expect(resB.ok && resB.data.items).toEqual([]);
  });

  it('enforces collector own-only permission filter in SQL query and strict filter options', async () => {
    const colList = await listTransactions(collectorA, { db, client }, {}, DAY2);
    expect(colList.ok).toBe(true);
    if (!colList.ok) return;
    expect(colList.data.items.map((i) => i.id)).toEqual([collectorDay2Id]);
    expect(colList.data.items[0]!.canReverse).toBe(false);

    const opts = await getTransactionFilterOptions(collectorA, { db, client });
    expect(opts.isCollector).toBe(true);
    expect(opts.canReverseAny).toBe(false);
    expect(opts.heads.map((h) => h.id)).toEqual([donHeadId]);
  });

  it('supports fund, head, type, and date range filters', async () => {
    const mfOnly = await listTransactions(adminA, { db, client }, { fundId: mfId }, DAY2);
    expect(mfOnly.ok && mfOnly.data.items.map((i) => i.id)).toEqual([cashierDay2Id]);

    const expOnly = await listTransactions(adminA, { db, client }, { type: 'expense' }, DAY2);
    expect(expOnly.ok && expOnly.data.items.map((i) => i.id)).toEqual([cashierDay1Id]);

    const day1Only = await listTransactions(adminA, { db, client }, { dateFrom: '2026-11-26', dateTo: '2026-11-26' }, DAY2);
    expect(day1Only.ok && day1Only.data.items.map((i) => i.id).sort()).toEqual([adminDay1Id, cashierDay1Id].sort());
  });

  it('computes per-row canReverse accurately (cashier own-same-day only, reversed entries blocked)', async () => {
    const cshList = await listTransactions(cashierA, { db, client }, { limit: 50 }, DAY2);
    expect(cshList.ok).toBe(true);
    if (!cshList.ok) return;

    const byId = new Map(cshList.data.items.map((i) => [i.id, i]));
    expect(byId.get(cashierDay2Id)?.canReverse).toBe(true); // own entry today (DAY2)
    expect(byId.get(cashierDay1Id)?.canReverse).toBe(false); // own entry yesterday (DAY1) -> denied
    expect(byId.get(adminDay1Id)?.canReverse).toBe(false); // someone else's entry -> denied

    // Reverse cashierDay2Id -> marks isReversed=true, canReverse=false, reversal row also canReverse=false
    const rev = await reverseEntry(
      cashierA,
      { db, client },
      { entryId: cashierDay2Id, reason: 'Duplicate entry', idempotencyKey: 'tx-rev-c2-123456' },
      { now: DAY2 },
    );
    expect(rev.ok).toBe(true);

    const after = await listTransactions(cashierA, { db, client }, { fundId: mfId }, DAY2);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    const afterMap = new Map(after.data.items.map((i) => [i.id, i]));
    expect(afterMap.get(cashierDay2Id)?.isReversed).toBe(true);
    expect(afterMap.get(cashierDay2Id)?.canReverse).toBe(false);
    expect(after.data.items.some((i) => i.type === 'reversal' && !i.canReverse)).toBe(true);
  });

  it('keeps legacy free-text slips searchable and preserves receiptBookNumber=null', async () => {
    const ts = DAY2.getTime() + 60_000;
    await exec(
      "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,payment_method_id,amount,is_in_kind,slip_number,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,'draft',?,?,?,?,?,10000,0,'Paper-042',?,?,?,?)",
      ['legacy-slip-row', 'ten-tx-a', 'income', '2026-11-25', 2026, gfId, donHeadId, cashId, 'idem-legacy-slip', adminA.user.id, adminA.user.id, ts],
    );
    await exec(
      `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
       SELECT 'jl-leg-1', 'ten-tx-a', 'legacy-slip-row', 1, id, fund_id, head_id, 10000, 0 FROM ledger_accounts WHERE tenant_id = 'ten-tx-a' AND key = ?
       UNION ALL
       SELECT 'jl-leg-2', 'ten-tx-a', 'legacy-slip-row', 2, id, fund_id, head_id, 0, 10000 FROM ledger_accounts WHERE tenant_id = 'ten-tx-a' AND key = ?`,
      [`${gfId}:asset_cash:-`, `${gfId}:income:${donHeadId}`],
    );
    await exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'legacy-slip-row'", [ts]);

    const res = await listTransactions(adminA, { db, client }, { search: 'paper-০৪২' }, DAY2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items.map((i) => i.id)).toEqual(['legacy-slip-row']);
    expect(res.data.items[0]!.slipNumber).toBe('Paper-042');
    expect(res.data.items[0]!.receiptBookNumber).toBeNull();
  });
});
