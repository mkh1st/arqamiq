/**
 * In-kind goods receive & storage tests (P7-S01):
 * - Quantity milli-unit decimal parsing (Bangla & ASCII, zero float rounding)
 * - Valued goods receipt: Dr asset_inventory / Cr income:<head>, v_fund_balances.inventory, receipt + audit
 * - Unvalued 0-line memo receipt: amount = 0, 0 journal lines (I1), bookValue = 0, receipt issued, no ৳ in PDF
 * - Store movement: status='stored', location, inventory_movements(type='store'), audit
 * - Collector assigned-head RBAC + collector scoping on listGoodsPageData
 * - Date bounds (FUTURE_DATE, BACKDATE_EXCEEDED, PERIOD_LOCKED), idempotency replay/conflict, tenant isolation
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { ensureSystemGoodsUnits, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { formatQuantity, parseQuantitySafe, toMilliUnits } from '@/lib/goods';
import { buildReceiptDocDefinition } from '@/lib/pdf/receipt-pdf';
import {
  computeProRataBookValueOut,
  distributeGoodsItem,
  listGoodsPageData,
  receiveGoods,
  sellGoodsItem,
  storeGoodsItem,
  writeOffGoodsItem,
} from './goods';
import { getPublicReceiptByToken, getTenantReceiptById } from './receipts';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;

const NOW = new Date('2026-11-28T06:00:00Z'); // 2026-11-28 12:00 Asia/Dhaka
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

let adminA: Ctx;
let cashierA: Ctx;
let collectorA: Ctx;
let adminB: Ctx;
let suspAdmin: Ctx;

let gfA = '';
let mfA = '';
let donHeadA = '';
let officeHeadA = '';
let zakatSubA = '';
let goodsGainA = '';
let expHeadA = '';
let donorA = '';

let gfB = '';
let donHeadB = '';

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-goods-'));
  client = createClient({ url: `file:${path.join(dir, 'g.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  await ensureSystemGoodsUnits(db);

  const ts = Date.now();
  const mkUser = async (id: string, name: string, mobile: string): Promise<CtxUser> => {
    await exec(
      'INSERT INTO users (id,name,mobile,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,0,1,?,?)',
      [id, name, mobile, `${id}@x.com`, ts, ts],
    );
    return { id, name, mobile, email: `${id}@x.com`, locale: 'bn' };
  };

  const uAdmA = await mkUser('ug-adm-a', 'অ্যাডমিন A', '+8801711100001');
  const uCashA = await mkUser('ug-cash-a', 'ক্যাশিয়ার A', '+8801711100002');
  const uColA = await mkUser('ug-col-a', 'আদায়কারী A', '+8801711100003');
  const uAdmB = await mkUser('ug-adm-b', 'Admin B', '+8801711100004');
  const uSusp = await mkUser('ug-susp', 'Susp Admin', '+8801711100005');

  const mkOrg = async (id: string, slug: string, owner: CtxUser, status = 'active') => {
    await exec(
      'INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, slug, `Org ${slug}`, `প্রতিষ্ঠান ${slug}`, '+8801700000000', 'Dhaka', status, owner.id, ts, ts],
    );
    await seedTenant(db, id);
  };

  await mkOrg('ten-g-a', 'g-a', uAdmA);
  await mkOrg('ten-g-b', 'g-b', uAdmB);
  await mkOrg('ten-g-s', 'g-s', uSusp, 'suspended');

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'mg-a1', 'ten-g-a', uAdmA.id, 'inst_admin', 'active', ts, ts,
      'mg-a2', 'ten-g-a', uCashA.id, 'cashier', 'active', ts, ts,
      'mg-a3', 'ten-g-a', uColA.id, 'collector', 'active', ts, ts,
      'mg-b1', 'ten-g-b', uAdmB.id, 'inst_admin', 'active', ts, ts,
      'mg-s1', 'ten-g-s', uSusp.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  const fA = await rows("SELECT id, code FROM funds WHERE tenant_id = 'ten-g-a'");
  gfA = String(fA.find((r) => r.code === 'GF')!.id);
  mfA = String(fA.find((r) => r.code === 'MF')!.id);

  const hA = await rows("SELECT id, code FROM heads WHERE tenant_id = 'ten-g-a'");
  donHeadA = String(hA.find((r) => r.code === 'DONATION')!.id);
  officeHeadA = String(hA.find((r) => r.code === 'OFFICE_INCOME')!.id);
  goodsGainA = String(hA.find((r) => r.code === 'GOODS_GAIN')!.id);
  expHeadA = String(hA.find((r) => r.code === 'FOOD')!.id);

  const subA = await rows("SELECT id FROM head_subtypes WHERE tenant_id = 'ten-g-a' AND code = 'ZAKAT'");
  zakatSubA = String(subA[0]!.id);

  // Scope collector A strictly to DONATION (not OFFICE_INCOME)
  await exec('INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)', [
    'ten-g-a',
    'mg-a3',
    donHeadA,
  ]);

  await exec(
    'INSERT INTO donors (id,tenant_id,donor_code,name,name_bn,mobile,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)',
    ['don-g-a1', 'ten-g-a', 'D-0001', 'Haji Karim', 'হাজী করিম', '+8801811111111', uAdmA.id, ts, ts],
  );
  donorA = 'don-g-a1';

  // Custom unit owned ONLY by tenant B
  await exec(
    "INSERT INTO goods_units (id, tenant_id, code, name, name_bn) VALUES ('gu-b-only', 'ten-g-b', 'bundle', 'Bundle', 'বান্ডিল')",
  );

  const fB = await rows("SELECT id FROM funds WHERE tenant_id = 'ten-g-b' AND code = 'GF'");
  gfB = String(fB[0]!.id);
  const hB = await rows("SELECT id FROM heads WHERE tenant_id = 'ten-g-b' AND code = 'DONATION'");
  donHeadB = String(hB[0]!.id);

  adminA = (await resolveCtx(db, uAdmA, 'g-a'))!;
  cashierA = (await resolveCtx(db, uCashA, 'g-a'))!;
  collectorA = (await resolveCtx(db, uColA, 'g-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'g-b'))!;
  suspAdmin = (await resolveCtx(db, uSusp, 'g-s'))!;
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

describe('milli-unit parsing & formatting (no float rounding)', () => {
  it('parses Bangla and ASCII decimals up to 3 places strictly', () => {
    expect(toMilliUnits('1.5')).toBe(1500);
    expect(toMilliUnits('১.৫')).toBe(1500);
    expect(toMilliUnits('19.999')).toBe(19_999);
    expect(toMilliUnits('১,২৫০.২৫')).toBe(1_250_250);
    expect(toMilliUnits('.5')).toBe(500);
    expect(() => toMilliUnits('1.1234')).toThrow(/TOO_MANY_DECIMALS/);
    expect(() => toMilliUnits('-1')).toThrow(/INVALID/);
    expect(parseQuantitySafe('০')).toEqual({ milli: null, error: 'mustBePositive' });
    expect(formatQuantity(1500, 'bn')).toBe('১.৫');
    expect(formatQuantity(1500, 'en')).toBe('1.5');
    expect(formatQuantity(10_000, 'bn')).toBe('১০');
  });
});

describe('receiveGoods (valued & unvalued memo) + storeGoodsItem', () => {
  let valuedItemId = '';
  let unvaluedItemId = '';
  let unvaluedShareToken = '';

  it('posts valued goods receipt: Dr asset_inventory / Cr income, updates v_fund_balances.inventory, issues receipt + audit', async () => {
    const res = await receiveGoods(
      adminA,
      { db, client },
      {
        fundId: gfA,
        headId: donHeadA,
        subtypeId: zakatSubA,
        description: 'আমন ধান',
        unitId: 'sys-unit-mon',
        quantity: '২.৫',
        estimatedValue: 350_000, // ৳3,500
        donorId: donorA,
        idempotencyKey: 'goods-val-1-123456',
      },
      { now: NOW },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.replay).toBe(false);
    expect(res.data.entry.type).toBe('goods_receipt');
    expect(res.data.entry.isInKind).toBe(true);
    expect(res.data.entry.amount).toBe(350_000);
    expect(res.data.item.quantityMilli).toBe(2500);
    expect(res.data.item.remainingMilli).toBe(2500);
    expect(res.data.item.estimatedValue).toBe(350_000);
    expect(res.data.item.bookValue).toBe(350_000);
    expect(res.data.item.status).toBe('received');
    expect(res.data.receipt.receiptNo).toMatch(/-2026-000001$/);
    valuedItemId = res.data.item.id;

    // 2 balanced lines: Dr asset_inventory, Cr income:<head>
    const lines = await rows(
      'SELECT la.type AS acc_type, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [res.data.entry.id],
    );
    expect(lines).toEqual([
      { acc_type: 'asset_inventory', debit: 350_000, credit: 0 },
      { acc_type: 'income', debit: 0, credit: 350_000 },
    ]);

    // v_fund_balances.inventory reflects 350_000
    const vfb = await rows("SELECT liquid, inventory FROM v_fund_balances WHERE tenant_id = 'ten-g-a' AND fund_id = ?", [
      gfA,
    ]);
    expect(vfb[0]).toEqual({ liquid: 0, inventory: 350_000 });

    // Audit row in same tx
    const audits = await rows("SELECT action, entity_id FROM audit_logs WHERE tenant_id = 'ten-g-a' AND entity_id = ?", [
      valuedItemId,
    ]);
    expect(audits).toEqual([{ action: 'goods.receive', entity_id: valuedItemId }]);

    // Receipt DTO includes goods details and isValued=true
    const staffRcpt = await getTenantReceiptById(adminA, { db, client }, res.data.receipt.id, NOW);
    expect(staffRcpt?.goods).toMatchObject({
      description: 'আমন ধান',
      quantityMilli: 2500,
      unitCode: 'mon',
      isValued: true,
    });
  });

  it('posts unvalued 0-line memo receipt (I1 exception): amount = 0, 0 lines, bookValue = 0, receipt has no ৳', async () => {
    const res = await receiveGoods(
      cashierA,
      { db, client },
      {
        fundId: mfA,
        headId: donHeadA,
        description: 'ওয়াকফ জমি',
        unitId: 'sys-unit-decimal',
        quantityMilli: 5000, // 5 decimal
        estimatedValue: null,
        location: 'মৌজা: মিরপুর',
        payerName: 'আব্দুল লতিফ',
        idempotencyKey: 'goods-memo-1-123456',
      },
      { now: NOW },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.entry.amount).toBe(0);
    expect(res.data.entry.isInKind).toBe(true);
    expect(res.data.item.estimatedValue).toBeNull();
    expect(res.data.item.bookValue).toBe(0);
    expect(res.data.item.status).toBe('stored');
    expect(res.data.item.location).toBe('মৌজা: মিরপুর');
    expect(res.data.receipt.receiptNo).toMatch(/-2026-000002$/);
    unvaluedItemId = res.data.item.id;
    unvaluedShareToken = res.data.receipt.shareToken;

    // Strictly 0 journal lines
    const lines = await rows('SELECT id FROM journal_lines WHERE entry_id = ?', [res.data.entry.id]);
    expect(lines).toHaveLength(0);

    // Initial store movement recorded when location provided
    const mvs = await rows('SELECT type, quantity_milli, note FROM inventory_movements WHERE item_id = ?', [
      unvaluedItemId,
    ]);
    expect(mvs).toEqual([{ type: 'store', quantity_milli: 5000, note: 'মৌজা: মিরপুর' }]);

    // Public receipt hides internal IDs & PDF omits ৳
    const pub = (await getPublicReceiptByToken(db, unvaluedShareToken))!;
    expect(pub.amount).toBe(0);
    expect(pub.goods).toMatchObject({
      description: 'ওয়াকফ জমি',
      quantityMilli: 5000,
      unitCode: 'decimal',
      isValued: false,
    });
    expect(JSON.stringify(pub)).not.toContain(unvaluedItemId);

    const def = buildReceiptDocDefinition(pub, 'bn', 'https://arqamiq.example/bn/receipt/t', {
      receiptTitle: 'রসিদ',
      voidWatermark: 'বাতিল',
      receiptNoLabel: 'রসিদ নম্বর',
      dateLabel: 'তারিখ',
      fundLabel: 'তহবিল',
      headLabel: 'খাত',
      methodLabel: 'মাধ্যম',
      payerLabel: 'দাতা',
      donorIdLabel: 'দাতা আইডি',
      amountLabel: 'পরিমাণ',
      inWordsLabel: 'কথায়',
      collectorLabel: 'আদায়কারী',
      verifyScanLabel: 'QR',
    });
    expect(JSON.stringify(def.content)).not.toContain('৳');
    expect(JSON.stringify(def.content)).not.toContain('শূন্য টাকা');
  });

  it('storeGoodsItem records store movement, updates status/location + audit, and blocks collector', async () => {
    // Collector cannot store
    const denied = await storeGoodsItem(
      collectorA,
      { db, client },
      { itemId: valuedItemId, location: 'Store A' },
      { now: NOW },
    );
    expect(denied).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Cashier can store
    const stored = await storeGoodsItem(
      cashierA,
      { db, client },
      { itemId: valuedItemId, location: 'উত্তর গুদাম, র‍্যাক ১', note: 'শুকনো স্থানে রাখা হয়েছে' },
      { now: NOW },
    );
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.data.item.status).toBe('stored');
    expect(stored.data.item.location).toBe('উত্তর গুদাম, র‍্যাক ১');
    expect(stored.data.movement).toMatchObject({
      type: 'store',
      quantityMilli: 2500,
      bookValueOut: 0,
      proceeds: 0,
      entryId: null,
      note: 'শুকনো স্থানে রাখা হয়েছে',
    });

    const audits = await rows(
      "SELECT action FROM audit_logs WHERE tenant_id = 'ten-g-a' AND entity_id = ? AND action = 'goods.store'",
      [valuedItemId],
    );
    expect(audits).toHaveLength(1);
  });

  it('enforces collector assigned-head RBAC, date bounds, period lock, and collector listing scope', async () => {
    // Collector allowed on assigned DONATION head
    const okCol = await receiveGoods(
      collectorA,
      { db, client },
      {
        fundId: gfA,
        headId: donHeadA,
        description: 'ছাগল',
        unitId: 'sys-unit-head',
        quantity: '1',
        estimatedValue: 120_000,
        idempotencyKey: 'goods-col-ok-12345',
      },
      { now: NOW },
    );
    expect(okCol.ok).toBe(true);

    // Collector denied on unassigned OFFICE_INCOME head
    const badHead = await receiveGoods(
      collectorA,
      { db, client },
      {
        fundId: gfA,
        headId: officeHeadA,
        description: 'বই',
        unitId: 'sys-unit-piece',
        quantity: '5',
        idempotencyKey: 'goods-col-bad-12345',
      },
      { now: NOW },
    );
    expect(badHead).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Collector cannot backdate
    const colBack = await receiveGoods(
      collectorA,
      { db, client },
      {
        fundId: gfA,
        headId: donHeadA,
        description: 'চাল',
        unitId: 'sys-unit-kg',
        quantity: '10',
        entryDate: '2026-11-27',
        idempotencyKey: 'goods-col-back-1234',
      },
      { now: NOW },
    );
    expect(colBack).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // Collector listGoodsPageData sees ONLY own received goods (1 item), admin sees all (3 items)
    const colPage = await listGoodsPageData(collectorA, { db, client }, NOW);
    expect(colPage.items).toHaveLength(1);
    expect(colPage.items[0]!.description).toBe('ছাগল');
    expect(colPage.canStore).toBe(false);

    const admPage = await listGoodsPageData(adminA, { db, client }, NOW);
    expect(admPage.items).toHaveLength(3);
    expect(admPage.canStore).toBe(true);
    expect(admPage.summary.unvaluedCount).toBe(1);

    // Future date & backdate exceeded
    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: donHeadA,
          description: 'চাল',
          unitId: 'sys-unit-kg',
          quantity: '10',
          entryDate: '2026-11-29',
          idempotencyKey: 'goods-fut-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FUTURE_DATE' });

    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: donHeadA,
          description: 'চাল',
          unitId: 'sys-unit-kg',
          quantity: '10',
          entryDate: '2026-11-10',
          idempotencyKey: 'goods-back-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // System head & expense head rejected
    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: goodsGainA,
          description: 'চাল',
          unitId: 'sys-unit-kg',
          quantity: '10',
          idempotencyKey: 'goods-sys-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'SYSTEM_HEAD_FORBIDDEN' });

    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: expHeadA,
          description: 'চাল',
          unitId: 'sys-unit-kg',
          quantity: '10',
          idempotencyKey: 'goods-exp-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'HEAD_KIND_MISMATCH' });

    // Period lock enforced
    await exec("INSERT INTO period_locks (tenant_id,period,locked_by,locked_at) VALUES ('ten-g-a','2026-11','ug-adm-a',?)", [
      Date.now(),
    ]);
    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: donHeadA,
          description: 'চাল',
          unitId: 'sys-unit-kg',
          quantity: '10',
          idempotencyKey: 'goods-lock-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
    await exec("DELETE FROM period_locks WHERE tenant_id = 'ten-g-a' AND period = '2026-11'");
  });

  it('replays idempotent retries cleanly and blocks conflicts + cross-tenant references + suspended tenants', async () => {
    const payload = {
      fundId: gfA,
      headId: donHeadA,
      description: 'বস্তা চাল',
      unitId: 'sys-unit-bosta',
      quantity: '3',
      estimatedValue: 600_000,
      idempotencyKey: 'goods-idem-1-123456',
    };
    const first = await receiveGoods(adminA, { db, client }, payload, { now: NOW });
    expect(first.ok).toBe(true);
    const second = await receiveGoods(adminA, { db, client }, payload, { now: NOW });
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.data.replay).toBe(true);
      expect(second.data.entry.id).toBe(first.data.entry.id);
      expect(second.data.item.id).toBe(first.data.item.id);
      expect(second.data.receipt.id).toBe(first.data.receipt.id);
    }

    // Conflict when payload differs
    expect(
      await receiveGoods(adminA, { db, client }, { ...payload, quantity: '4' }, { now: NOW }),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Conflict when another user reuses same key
    expect(
      await receiveGoods(cashierA, { db, client }, payload, { now: NOW }),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Cross-tenant unit, fund, head, and store isolation
    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: donHeadA,
          description: 'Foreign unit',
          unitId: 'gu-b-only',
          quantity: '1',
          idempotencyKey: 'goods-xt-u-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfB,
          headId: donHeadA,
          description: 'Foreign fund',
          unitId: 'sys-unit-kg',
          quantity: '1',
          idempotencyKey: 'goods-xt-f-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    expect(
      await receiveGoods(
        adminA,
        { db, client },
        {
          fundId: gfA,
          headId: donHeadB,
          description: 'Foreign head',
          unitId: 'sys-unit-kg',
          quantity: '1',
          idempotencyKey: 'goods-xt-h-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    expect(
      await storeGoodsItem(adminB, { db, client }, { itemId: valuedItemId, location: 'Hack' }, { now: NOW }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Suspended tenant blocked
    const suspF = await rows("SELECT id FROM funds WHERE tenant_id = 'ten-g-s' AND code = 'GF'");
    const suspH = await rows("SELECT id FROM heads WHERE tenant_id = 'ten-g-s' AND code = 'DONATION'");
    expect(
      await receiveGoods(
        suspAdmin,
        { db, client },
        {
          fundId: String(suspF[0]!.id),
          headId: String(suspH[0]!.id),
          description: 'Blocked',
          unitId: 'sys-unit-kg',
          quantity: '1',
          idempotencyKey: 'goods-susp-123456',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
  });
});

describe('goods disposal: pro-rata book value, sell, distribute, write-off (P7-S02)', () => {
  let cashPmA = '';
  let bankPmA = '';
  let cashPmB = '';

  beforeAll(async () => {
    const pmsA = await rows("SELECT id, type FROM payment_methods WHERE tenant_id = 'ten-g-a'");
    cashPmA = String(pmsA.find((p) => p.type === 'cash')!.id);
    await exec(
      "INSERT INTO payment_methods (id, tenant_id, type, label, is_active, created_at) VALUES ('pm-g-bank-a', 'ten-g-a', 'bank', 'Islami Bank', 1, ?)",
      [Date.now()],
    );
    bankPmA = 'pm-g-bank-a';

    const pmsB = await rows("SELECT id, type FROM payment_methods WHERE tenant_id = 'ten-g-b'");
    cashPmB = String(pmsB.find((p) => p.type === 'cash')!.id);
  });

  it('computes exact BigInt pro-rata book value out and leaves zero rounding dust on last disposal', () => {
    // 100 poisha split 1/3, 1/3, 1/3 -> 33, 34, 33 = 100 (zero dust)
    const b1 = computeProRataBookValueOut(100, 1000, 3000);
    expect(b1).toBe(33);
    const b2 = computeProRataBookValueOut(100 - b1, 1000, 2000);
    expect(b2).toBe(34); // 67 * 1000 / 2000 = 33.5 -> half-up 34
    const b3 = computeProRataBookValueOut(100 - b1 - b2, 1000, 1000);
    expect(b3).toBe(33);
    expect(b1 + b2 + b3).toBe(100);

    // Half-up ties
    expect(computeProRataBookValueOut(1, 1000, 2000)).toBe(1);
    expect(computeProRataBookValueOut(1, 1000, 3000)).toBe(0);
    expect(computeProRataBookValueOut(2, 1000, 3000)).toBe(1);
    expect(computeProRataBookValueOut(0, 1000, 2000)).toBe(0);
    expect(() => computeProRataBookValueOut(100, 0, 1000)).toThrow();
    expect(() => computeProRataBookValueOut(100, 1001, 1000)).toThrow();
  });

  it('supports 3-part partial disposal (sell gain, distribute, write-off) leaving zero dust (remainingMilli=0 => bookValue=0)', async () => {
    // Receive 3 mon valued at 10,000 poisha (৳100.00) -> 3333, 3334, 3333
    const rec = await receiveGoods(
      adminA,
      { db, client },
      {
        fundId: mfA,
        headId: donHeadA,
        description: 'তিন বস্তা গম',
        unitId: 'sys-unit-bosta',
        quantity: '3',
        estimatedValue: 10_000,
        idempotencyKey: 'goods-3part-rec-1',
      },
      { now: NOW },
    );
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;
    const itemId = rec.data.item.id;

    // Part 1: Sell 1 bosta (B = 3333) for P = 4000 (GAIN = 667)
    const sell1 = await sellGoodsItem(
      cashierA,
      { db, client },
      {
        itemId,
        quantity: '1',
        proceeds: 4000,
        paymentMethodId: cashPmA,
        note: 'Part 1 sale',
        idempotencyKey: 'goods-3part-sell-1',
      },
      { now: NOW },
    );
    expect(sell1.ok).toBe(true);
    if (!sell1.ok) return;
    expect(sell1.data.bookValueOut).toBe(3333);
    expect(sell1.data.item.remainingMilli).toBe(2000);
    expect(sell1.data.item.bookValue).toBe(6667);
    expect(sell1.data.item.status).toBe('partially_disposed');
    expect(sell1.data.entry.type).toBe('goods_sale');
    expect(sell1.data.entry.amount).toBe(4000);

    const sell1Lines = await rows(
      'SELECT la.type AS acc_type, h.code AS head_code, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id LEFT JOIN heads h ON h.id = la.head_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [sell1.data.entry.id],
    );
    expect(sell1Lines).toEqual([
      { acc_type: 'asset_cash', head_code: null, debit: 4000, credit: 0 },
      { acc_type: 'asset_inventory', head_code: null, debit: 0, credit: 3333 },
      { acc_type: 'income', head_code: 'GOODS_GAIN', debit: 0, credit: 667 },
    ]);

    // Part 2: Distribute 1 bosta (B = round(6667 * 1000 / 2000) = 3334)
    const dist2 = await distributeGoodsItem(
      cashierA,
      { db, client },
      {
        itemId,
        quantityMilli: 1000,
        note: 'এতিমদের বিতরণ',
        idempotencyKey: 'goods-3part-dist-2',
      },
      { now: NOW },
    );
    expect(dist2.ok).toBe(true);
    if (!dist2.ok) return;
    expect(dist2.data.bookValueOut).toBe(3334);
    expect(dist2.data.item.remainingMilli).toBe(1000);
    expect(dist2.data.item.bookValue).toBe(3333);
    expect(dist2.data.item.status).toBe('partially_disposed');
    expect(dist2.data.entry?.type).toBe('goods_distribution');
    expect(dist2.data.entry?.amount).toBe(3334);

    const dist2Lines = await rows(
      'SELECT la.type AS acc_type, h.code AS head_code, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id LEFT JOIN heads h ON h.id = la.head_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [dist2.data.entry!.id],
    );
    expect(dist2Lines).toEqual([
      { acc_type: 'expense', head_code: 'GOODS_DIST', debit: 3334, credit: 0 },
      { acc_type: 'asset_inventory', head_code: null, debit: 0, credit: 3334 },
    ]);

    // Exceeding remainingMilli (1000) must be blocked cleanly with NEGATIVE_INVENTORY
    expect(
      await sellGoodsItem(
        adminA,
        { db, client },
        {
          itemId,
          quantity: '1.5',
          proceeds: 5000,
          paymentMethodId: cashPmA,
          idempotencyKey: 'goods-exceed-12345',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NEGATIVE_INVENTORY' });

    // Part 3: Write-off final 1 bosta (B = entire remaining 3333 -> zero dust!)
    const wo3 = await writeOffGoodsItem(
      adminA,
      { db, client },
      {
        itemId,
        quantity: '1',
        reason: 'বৃষ্টিতে নষ্ট হয়ে গেছে',
        idempotencyKey: 'goods-3part-wo-3',
      },
      { now: NOW },
    );
    expect(wo3.ok).toBe(true);
    if (!wo3.ok) return;
    expect(wo3.data.bookValueOut).toBe(3333);
    expect(wo3.data.item.remainingMilli).toBe(0);
    expect(wo3.data.item.bookValue).toBe(0);
    expect(wo3.data.item.status).toBe('written_off');
    expect(wo3.data.entry?.type).toBe('goods_writeoff');
    expect(wo3.data.entry?.amount).toBe(3333);

    const wo3Lines = await rows(
      'SELECT la.type AS acc_type, h.code AS head_code, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id LEFT JOIN heads h ON h.id = la.head_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [wo3.data.entry!.id],
    );
    expect(wo3Lines).toEqual([
      { acc_type: 'expense', head_code: 'GOODS_LOSS', debit: 3333, credit: 0 },
      { acc_type: 'asset_inventory', head_code: null, debit: 0, credit: 3333 },
    ]);

    // Any further disposal after remainingMilli === 0 returns NEGATIVE_INVENTORY
    expect(
      await distributeGoodsItem(
        adminA,
        { db, client },
        { itemId, quantityMilli: 1, idempotencyKey: 'goods-empty-dist-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NEGATIVE_INVENTORY' });

    // MF inventory balance is zero (note: earlier unvalued MF item had bookValue 0)
    const vfb = await rows("SELECT inventory FROM v_fund_balances WHERE tenant_id = 'ten-g-a' AND fund_id = ?", [mfA]);
    expect(vfb[0]!.inventory).toBe(0);

    // Audits recorded for sell, distribute, writeoff
    const audits = await rows(
      "SELECT action FROM audit_logs WHERE tenant_id = 'ten-g-a' AND entity_id = ? ORDER BY created_at ASC",
      [itemId],
    );
    expect(audits.map((a) => a.action)).toEqual(['goods.receive', 'goods.sell', 'goods.distribute', 'goods.writeoff']);
  });

  it('posts sale at loss (P < B), sale at book (P === B), and terminal sold status', async () => {
    // Receive 2 kg valued at 20,000 poisha (৳200)
    const rec = await receiveGoods(
      adminA,
      { db, client },
      {
        fundId: gfA,
        headId: donHeadA,
        description: 'খেজুর',
        unitId: 'sys-unit-kg',
        quantity: '2',
        estimatedValue: 20_000,
        idempotencyKey: 'goods-dates-rec-1',
      },
      { now: NOW },
    );
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;
    const itemId = rec.data.item.id;

    // Sell 1 kg (B = 10,000) for P = 7,500 (LOSS = 2,500) into bank
    const sellLoss = await sellGoodsItem(
      adminA,
      { db, client },
      {
        itemId,
        quantity: '1',
        proceeds: 7_500,
        paymentMethodId: bankPmA,
        idempotencyKey: 'goods-dates-loss-1',
      },
      { now: NOW },
    );
    expect(sellLoss.ok).toBe(true);
    if (!sellLoss.ok) return;
    expect(sellLoss.data.entry.amount).toBe(10_000);
    expect(sellLoss.data.item.status).toBe('partially_disposed');
    const lossLines = await rows(
      'SELECT la.type AS acc_type, h.code AS head_code, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id LEFT JOIN heads h ON h.id = la.head_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [sellLoss.data.entry.id],
    );
    expect(lossLines).toEqual([
      { acc_type: 'asset_bank', head_code: null, debit: 7_500, credit: 0 },
      { acc_type: 'expense', head_code: 'GOODS_LOSS', debit: 2_500, credit: 0 },
      { acc_type: 'asset_inventory', head_code: null, debit: 0, credit: 10_000 },
    ]);

    // Sell remaining 1 kg (B = 10,000) at book P = 10,000 (2 lines, no gain/loss)
    const sellBook = await sellGoodsItem(
      cashierA,
      { db, client },
      {
        itemId,
        quantity: '1',
        proceeds: 10_000,
        paymentMethodId: cashPmA,
        idempotencyKey: 'goods-dates-book-2',
      },
      { now: NOW },
    );
    expect(sellBook.ok).toBe(true);
    if (!sellBook.ok) return;
    expect(sellBook.data.entry.amount).toBe(10_000);
    expect(sellBook.data.entry.headId).toBeNull();
    expect(sellBook.data.item.remainingMilli).toBe(0);
    expect(sellBook.data.item.bookValue).toBe(0);
    expect(sellBook.data.item.status).toBe('sold');
    const bookLines = await rows(
      'SELECT la.type AS acc_type, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [sellBook.data.entry.id],
    );
    expect(bookLines).toEqual([
      { acc_type: 'asset_cash', debit: 10_000, credit: 0 },
      { acc_type: 'asset_inventory', debit: 0, credit: 10_000 },
    ]);
  });

  it('handles unvalued sale (GOODS_GAIN), unvalued distribution (movement only), and unvalued write-off (movement only)', async () => {
    const rec = await receiveGoods(
      adminA,
      { db, client },
      {
        fundId: gfA,
        headId: donHeadA,
        description: 'পুরাতন আসবাব',
        unitId: 'sys-unit-piece',
        quantity: '5',
        estimatedValue: null,
        idempotencyKey: 'goods-unval-rec-1',
      },
      { now: NOW },
    );
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;
    const itemId = rec.data.item.id;

    // 1. Unvalued sell 2 pieces for P = 50,000 -> Dr cash 50,000 / Cr GOODS_GAIN 50,000
    const sellUnval = await sellGoodsItem(
      cashierA,
      { db, client },
      {
        itemId,
        quantity: '2',
        proceeds: 50_000,
        paymentMethodId: cashPmA,
        idempotencyKey: 'goods-unval-sell-1',
      },
      { now: NOW },
    );
    expect(sellUnval.ok).toBe(true);
    if (!sellUnval.ok) return;
    expect(sellUnval.data.bookValueOut).toBe(0);
    expect(sellUnval.data.entry.amount).toBe(50_000);
    expect(sellUnval.data.item.remainingMilli).toBe(3000);
    expect(sellUnval.data.item.status).toBe('partially_disposed');
    const sellLines = await rows(
      'SELECT la.type AS acc_type, h.code AS head_code, jl.debit, jl.credit FROM journal_lines jl JOIN ledger_accounts la ON la.id = jl.account_id LEFT JOIN heads h ON h.id = la.head_id WHERE jl.entry_id = ? ORDER BY jl.line_no',
      [sellUnval.data.entry.id],
    );
    expect(sellLines).toEqual([
      { acc_type: 'asset_cash', head_code: null, debit: 50_000, credit: 0 },
      { acc_type: 'income', head_code: 'GOODS_GAIN', debit: 0, credit: 50_000 },
    ]);

    // 2. Unvalued distribute 2 pieces -> movement only, entry = null
    const distUnval = await distributeGoodsItem(
      cashierA,
      { db, client },
      {
        itemId,
        quantity: '2',
        note: 'দরিদ্র পরিবারকে প্রদান',
        idempotencyKey: 'goods-unval-dist-2',
      },
      { now: NOW },
    );
    expect(distUnval.ok).toBe(true);
    if (!distUnval.ok) return;
    expect(distUnval.data.entry).toBeNull();
    expect(distUnval.data.bookValueOut).toBe(0);
    expect(distUnval.data.movement.entryId).toBeNull();
    expect(distUnval.data.item.remainingMilli).toBe(1000);
    expect(distUnval.data.item.status).toBe('partially_disposed');

    // 3. Unvalued write-off final 1 piece -> movement only, entry = null, status = written_off
    const woUnval = await writeOffGoodsItem(
      adminA,
      { db, client },
      {
        itemId,
        quantity: '1',
        reason: 'ভেঙে ব্যবহারের অযোগ্য হয়েছে',
        idempotencyKey: 'goods-unval-wo-3',
      },
      { now: NOW },
    );
    expect(woUnval.ok).toBe(true);
    if (!woUnval.ok) return;
    expect(woUnval.data.entry).toBeNull();
    expect(woUnval.data.movement.entryId).toBeNull();
    expect(woUnval.data.item.remainingMilli).toBe(0);
    expect(woUnval.data.item.status).toBe('written_off');
  });

  it('enforces RBAC (cashier FORBIDDEN on write-off, collector FORBIDDEN on all disposals), validation, idempotency, date bounds & tenant isolation', async () => {
    const rec = await receiveGoods(
      adminA,
      { db, client },
      {
        fundId: gfA,
        headId: donHeadA,
        description: 'শীতের কম্বল',
        unitId: 'sys-unit-piece',
        quantity: '10',
        estimatedValue: 100_000,
        idempotencyKey: 'goods-rbac-rec-1',
      },
      { now: NOW },
    );
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;
    const itemId = rec.data.item.id;

    // Cashier gets FORBIDDEN on write-off
    expect(
      await writeOffGoodsItem(
        cashierA,
        { db, client },
        {
          itemId,
          quantity: '1',
          reason: 'পোকায় কেটেছে',
          idempotencyKey: 'goods-cash-wo-1',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Collector gets FORBIDDEN on sell, distribute, write-off
    expect(
      await sellGoodsItem(
        collectorA,
        { db, client },
        { itemId, quantity: '1', proceeds: 5000, paymentMethodId: cashPmA, idempotencyKey: 'goods-col-sell-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(
      await distributeGoodsItem(
        collectorA,
        { db, client },
        { itemId, quantity: '1', idempotencyKey: 'goods-col-dist-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(
      await writeOffGoodsItem(
        collectorA,
        { db, client },
        { itemId, quantity: '1', reason: 'পোকায় কেটেছে', idempotencyKey: 'goods-col-wo-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Write-off reason < 5 trimmed chars rejected
    const shortReason = await writeOffGoodsItem(
      adminA,
      { db, client },
      { itemId, quantity: '1', reason: '   abcd   ', idempotencyKey: 'goods-wo-short-1' },
      { now: NOW },
    );
    expect(shortReason.ok).toBe(false);
    if (!shortReason.ok) expect(shortReason.code).toBe('INVALID_INPUT');

    // Cross-tenant isolation (tenant B cannot sell/distribute/write-off tenant A item, nor use tenant B paymentMethod on tenant A)
    expect(
      await sellGoodsItem(
        adminB,
        { db, client },
        { itemId, quantity: '1', proceeds: 1000, paymentMethodId: cashPmB, idempotencyKey: 'goods-xt-sell-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await sellGoodsItem(
        adminA,
        { db, client },
        { itemId, quantity: '1', proceeds: 1000, paymentMethodId: cashPmB, idempotencyKey: 'goods-xt-pm-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await distributeGoodsItem(
        adminB,
        { db, client },
        { itemId, quantity: '1', idempotencyKey: 'goods-xt-dist-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await writeOffGoodsItem(
        adminB,
        { db, client },
        { itemId, quantity: '1', reason: 'Cross tenant', idempotencyKey: 'goods-xt-wo-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Idempotency replay & conflict on sell
    const sellPayload = {
      itemId,
      quantity: '2',
      proceeds: 25_000,
      paymentMethodId: cashPmA,
      idempotencyKey: 'goods-sell-idem-1',
    };
    const first = await sellGoodsItem(adminA, { db, client }, sellPayload, { now: NOW });
    const second = await sellGoodsItem(adminA, { db, client }, sellPayload, { now: NOW });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.data.replay).toBe(true);
      expect(second.data.entry.id).toBe(first.data.entry.id);
      expect(second.data.item.remainingMilli).toBe(8000);
    }
    expect(
      await sellGoodsItem(adminA, { db, client }, { ...sellPayload, proceeds: 26_000 }, { now: NOW }),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Date bounds & period lock
    expect(
      await distributeGoodsItem(
        adminA,
        { db, client },
        { itemId, quantity: '1', entryDate: '2026-11-29', idempotencyKey: 'goods-disp-fut-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FUTURE_DATE' });
    expect(
      await distributeGoodsItem(
        adminA,
        { db, client },
        { itemId, quantity: '1', entryDate: '2026-11-01', idempotencyKey: 'goods-disp-back-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // listGoodsPageData flags & paymentMethods
    const admView = await listGoodsPageData(adminA, { db, client }, NOW);
    expect(admView.canDispose).toBe(true);
    expect(admView.canWriteOff).toBe(true);
    expect(admView.paymentMethods.length).toBeGreaterThanOrEqual(2);

    const cashView = await listGoodsPageData(cashierA, { db, client }, NOW);
    expect(cashView.canDispose).toBe(true);
    expect(cashView.canWriteOff).toBe(false);

    const colView = await listGoodsPageData(collectorA, { db, client }, NOW);
    expect(colView.canDispose).toBe(false);
    expect(colView.canWriteOff).toBe(false);

    // Tenant trial balance must remain 0 across all ledger accounts
    const tb = await rows("SELECT COALESCE(SUM(balance), 0) AS total FROM ledger_accounts WHERE tenant_id = 'ten-g-a'");
    expect(tb[0]!.total).toBe(0);
  });
});
