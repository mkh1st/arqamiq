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
import { listGoodsPageData, receiveGoods, storeGoodsItem } from './goods';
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
