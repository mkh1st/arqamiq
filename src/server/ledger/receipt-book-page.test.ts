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
import {
  checkReceiptBookPage,
  formatPaperSlipDisplay,
  parseReceiptPageNumber,
  type ActiveReceiptBookRanges,
} from '@/lib/receipt-book-page';
import { assignBook, createBook, readRegister, returnBook } from '@/server/receipt-books/service';
import { receiveGoods } from './goods';
import { createPledge, recordPledgePayment } from './pledge';
import { postEntry } from './post';
import { loadUserReceiptBookRanges } from './receipt-book-page';
import { getPublicReceiptByToken, getTenantReceiptById } from './receipts';
import { reverseEntry } from './reverse';

describe('pure paper receipt book page helpers', () => {
  it('parses Bangla and English digits canonically and rejects non-digits or out-of-bounds values', () => {
    expect(parseReceiptPageNumber('')).toEqual({ kind: 'empty' });
    expect(parseReceiptPageNumber('   \u00A0\u200B  ')).toEqual({ kind: 'empty' });
    expect(parseReceiptPageNumber(null)).toEqual({ kind: 'empty' });
    expect(parseReceiptPageNumber(undefined)).toEqual({ kind: 'empty' });

    expect(parseReceiptPageNumber('120')).toEqual({ kind: 'page', page: 120, canonical: '120' });
    expect(parseReceiptPageNumber('১২০')).toEqual({ kind: 'page', page: 120, canonical: '120' });
    expect(parseReceiptPageNumber(' 0105 ')).toEqual({ kind: 'page', page: 105, canonical: '105' });
    expect(parseReceiptPageNumber('০১০৫')).toEqual({ kind: 'page', page: 105, canonical: '105' });

    expect(parseReceiptPageNumber('0')).toEqual({ kind: 'invalid' });
    expect(parseReceiptPageNumber('০')).toEqual({ kind: 'invalid' });
    expect(parseReceiptPageNumber('-5')).toEqual({ kind: 'invalid' });
    expect(parseReceiptPageNumber('12.5')).toEqual({ kind: 'invalid' });
    expect(parseReceiptPageNumber('BK-105')).toEqual({ kind: 'invalid' });
    expect(parseReceiptPageNumber('abc')).toEqual({ kind: 'invalid' });
    expect(parseReceiptPageNumber('1000000')).toEqual({ kind: 'invalid' });
  });

  it('checks page against multiple book ranges and used pages', () => {
    const active: ActiveReceiptBookRanges = {
      ranges: { '01': [101, 150], '05': [555, 600] },
      usedPages: [105, 560],
    };
    expect(checkReceiptBookPage('', active)).toEqual({ status: 'empty' });
    expect(checkReceiptBookPage('120', active)).toEqual({
      status: 'valid',
      page: 120,
      canonical: '120',
      bookNumber: '01',
    });
    expect(checkReceiptBookPage('৫৭৫', active)).toEqual({
      status: 'valid',
      page: 575,
      canonical: '575',
      bookNumber: '05',
    });
    expect(checkReceiptBookPage('151', active)).toEqual({
      status: 'out_of_range',
      page: 151,
      canonical: '151',
    });
    expect(checkReceiptBookPage('300', active)).toEqual({
      status: 'out_of_range',
      page: 300,
      canonical: '300',
    });
    expect(checkReceiptBookPage('১০৫', active)).toEqual({
      status: 'already_used',
      page: 105,
      canonical: '105',
      bookNumber: '01',
    });
    expect(checkReceiptBookPage('120', active, [120])).toEqual({
      status: 'already_used',
      page: 120,
      canonical: '120',
      bookNumber: '01',
    });
    expect(checkReceiptBookPage('abc', active)).toEqual({ status: 'invalid_format' });
    expect(checkReceiptBookPage('120', { ranges: {}, usedPages: [] })).toEqual({ status: 'no_books' });
  });

  it('formats book + page in bn/en while leaving legacy free-text slips unchanged', () => {
    expect(formatPaperSlipDisplay(null, null, 'bn')).toBeNull();
    expect(formatPaperSlipDisplay('BK-77', null, 'bn')).toBe('BK-77');
    expect(formatPaperSlipDisplay('BK-77', null, 'en')).toBe('BK-77');
    expect(formatPaperSlipDisplay('105', '01', 'bn')).toBe('বই ০১ · পৃষ্ঠা ১০৫');
    expect(formatPaperSlipDisplay('105', '01', 'en')).toBe('Book 01 · Page 105');
  });
});

describe('paper receipt book page integration', () => {
  let dir: string;
  let client: Client;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let seq = 0;

  const NOW = new Date('2026-11-24T06:00:00Z');
  const TODAY = '2026-11-24';
  const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
  const rows = async (sql: string, args: unknown[] = []) =>
    (await exec(sql, args)).rows as unknown as Record<string, unknown>[];
  const key = (prefix = 'rb-idem') => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;

  interface TenantFixtures {
    tenantId: string;
    gfId: string;
    cashId: string;
    donHeadId: string;
    officeHeadId: string;
    donorId: string;
    adminCtx: Ctx;
    cashierCtx: Ctx;
    collectorCtx: Ctx;
    superAdminUser: CtxUser;
  }

  let tA: TenantFixtures;
  let tB: TenantFixtures;

  async function mkUser(id: string, superAdmin = 0): Promise<CtxUser> {
    const ts = NOW.getTime();
    await exec(
      'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)',
      [id, `User ${id}`, `${id}@example.com`, superAdmin, ts, ts],
    );
    return { id, name: `User ${id}`, mobile: null, email: `${id}@example.com`, locale: 'bn' };
  }

  async function setupTenant(tag: string, superAdminUser: CtxUser): Promise<TenantFixtures> {
    const ts = NOW.getTime();
    const tenantId = `ten-rb-${tag}`;
    const slug = `rb-${tag}`;
    const admin = await mkUser(`u-rb-${tag}-adm`);
    const cashier = await mkUser(`u-rb-${tag}-csh`);
    const collector = await mkUser(`u-rb-${tag}-col`);

    await exec(
      'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [tenantId, slug, `Org ${tag}`, '+8801700000000', 'Dhaka', 'AQ', 'active', admin.id, ts, ts],
    );
    await seedTenant(db, tenantId);

    await exec(
      'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
      [
        `m-rb-${tag}-adm`, tenantId, admin.id, 'inst_admin', 'active', ts, ts,
        `m-rb-${tag}-csh`, tenantId, cashier.id, 'cashier', 'active', ts, ts,
        `m-rb-${tag}-col`, tenantId, collector.id, 'collector', 'active', ts, ts,
      ],
    );

    const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
    const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
    const [pm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);

    const gfId = String(fRows.find((f) => f.code === 'GF')!.id);
    const donHeadId = String(hRows.find((h) => h.code === 'DONATION')!.id);
    const officeHeadId = String(hRows.find((h) => h.code === 'OFFICE_INCOME')!.id);
    const cashId = String(pm!.id);

    await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [
      tenantId,
      `m-rb-${tag}-col`,
      donHeadId,
    ]);

    const donorId = `don-rb-${tag}`;
    await exec(
      'INSERT INTO donors (id,tenant_id,donor_code,name,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)',
      [donorId, tenantId, 'D-0001', `Donor ${tag}`, admin.id, ts, ts],
    );

    const adminCtx = (await resolveCtx(db, admin, slug))!;
    const cashierCtx = (await resolveCtx(db, cashier, slug))!;
    const collectorCtx = (await resolveCtx(db, collector, slug))!;
    return {
      tenantId,
      gfId,
      cashId,
      donHeadId,
      officeHeadId,
      donorId,
      adminCtx,
      cashierCtx,
      collectorCtx,
      superAdminUser,
    };
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aq-rb-page-'));
    client = createClient({ url: `file:${path.join(dir, 'rb-page.db').replaceAll('\\', '/')}` });
    await migrateDb(client);
    db = drizzle(client, { schema });
    await ensureSystemGoodsUnits(db);

    const sa = await mkUser('u-rb-sa', 1);
    tA = await setupTenant('a', sa);
    tB = await setupTenant('b', sa);
  });

  afterAll(async () => {
    client.close();
    await new Promise((r) => setTimeout(r, 150));
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* temp */
    }
  });

  it('auto-detects book across multiple active books, enforces range/ownership/uniqueness, and keeps slip optional', async () => {
    const deps = { db, client };

    expect(await createBook(tA.adminCtx, deps, { bookNumber: '01', pageFrom: 101, pageTo: 150 })).toBe('created');
    expect(await createBook(tA.adminCtx, deps, { bookNumber: '05', pageFrom: 555, pageTo: 600 })).toBe('created');
    expect(await createBook(tA.adminCtx, deps, { bookNumber: '09', pageFrom: 901, pageTo: 950 })).toBe('created');
    expect(await createBook(tB.adminCtx, deps, { bookNumber: '01', pageFrom: 101, pageTo: 150 })).toBe('created');

    const regA = await readRegister(tA.adminCtx, deps);
    const book01 = regA.books.find((b) => b.bookNumber === '01')!;
    const book05 = regA.books.find((b) => b.bookNumber === '05')!;
    const book09 = regA.books.find((b) => b.bookNumber === '09')!;
    const regB = await readRegister(tB.adminCtx, deps);
    const bookB01 = regB.books.find((b) => b.bookNumber === '01')!;

    expect(await assignBook(tA.adminCtx, deps, { bookId: book01.id, membershipId: tA.adminCtx.membership.id })).toBe('assigned');
    expect(await assignBook(tA.adminCtx, deps, { bookId: book05.id, membershipId: tA.adminCtx.membership.id })).toBe('assigned');
    expect(await assignBook(tA.adminCtx, deps, { bookId: book09.id, membershipId: tA.cashierCtx.membership.id })).toBe('assigned');
    expect(await assignBook(tB.adminCtx, deps, { bookId: bookB01.id, membershipId: tB.adminCtx.membership.id })).toBe('assigned');

    expect(await loadUserReceiptBookRanges(tA.adminCtx, deps)).toEqual({
      ranges: { '01': [101, 150], '05': [555, 600] },
      usedPages: [],
    });
    expect(await loadUserReceiptBookRanges(tA.cashierCtx, deps)).toEqual({
      ranges: { '09': [901, 950] },
      usedPages: [],
    });
    expect(await loadUserReceiptBookRanges(tA.collectorCtx, deps)).toEqual({
      ranges: {},
      usedPages: [],
    });

    // Optional slip (empty/null) works with or without active books
    const optionalRes = await postEntry(
      tA.collectorCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 5_000,
        entryDate: TODAY,
        slipNumber: '  ',
        idempotencyKey: key('opt'),
      },
      { now: NOW },
    );
    expect(optionalRes.ok).toBe(true);
    if (optionalRes.ok) {
      expect(optionalRes.data.entry.slipNumber).toBeNull();
      expect(optionalRes.data.entry.receiptBookId).toBeNull();
      expect(optionalRes.data.entry.receiptBookAssignmentId).toBeNull();
    }

    // Book 01 via Bangla digits ('১২০' -> '120') and Book 05 ('560')
    const idem120 = key('p120');
    const res120 = await postEntry(
      tA.adminCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 20_000,
        entryDate: TODAY,
        slipNumber: '১২০',
        idempotencyKey: idem120,
      },
      { now: NOW },
    );
    expect(res120.ok).toBe(true);
    if (!res120.ok || !res120.data.receipt) return;
    expect(res120.data.entry.slipNumber).toBe('120');
    expect(res120.data.entry.receiptBookId).toBe(book01.id);

    const res560 = await postEntry(
      tA.adminCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 30_000,
        entryDate: TODAY,
        slipNumber: '560',
        idempotencyKey: key('p560'),
      },
      { now: NOW },
    );
    expect(res560.ok).toBe(true);
    if (!res560.ok) return;
    expect(res560.data.entry.slipNumber).toBe('560');
    expect(res560.data.entry.receiptBookId).toBe(book05.id);

    // Staff receipt includes book number; public receipt exposes neither slipNumber nor receiptBookNumber
    const staffRcpt = await getTenantReceiptById(tA.adminCtx, deps, res120.data.receipt.id, NOW);
    expect(staffRcpt?.slipNumber).toBe('120');
    expect(staffRcpt?.receiptBookNumber).toBe('01');

    const publicRcpt = await getPublicReceiptByToken(db, res120.data.receipt.shareToken);
    expect(publicRcpt).not.toBeNull();
    expect('slipNumber' in (publicRcpt as unknown as Record<string, unknown>)).toBe(false);
    expect('receiptBookNumber' in (publicRcpt as unknown as Record<string, unknown>)).toBe(false);

    // loadUserReceiptBookRanges now shows [120, 560] as used for adminA and still [] for cashierA
    expect(await loadUserReceiptBookRanges(tA.adminCtx, deps)).toEqual({
      ranges: { '01': [101, 150], '05': [555, 600] },
      usedPages: [120, 560],
    });
    expect(await loadUserReceiptBookRanges(tA.cashierCtx, deps)).toEqual({
      ranges: { '09': [901, 950] },
      usedPages: [],
    });

    // Idempotent retry with ASCII '120' matches Bangla '১২০'; changing/dropping page fails with IDEMPOTENCY_CONFLICT
    const replay120 = await postEntry(
      tA.adminCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 20_000,
        entryDate: TODAY,
        slipNumber: '120',
        idempotencyKey: idem120,
      },
      { now: NOW },
    );
    expect(replay120.ok && replay120.data.replay).toBe(true);
    expect(
      await postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 20_000,
          entryDate: TODAY,
          slipNumber: '121',
          idempotencyKey: idem120,
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    expect(
      await postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 20_000,
          entryDate: TODAY,
          slipNumber: null,
          idempotencyKey: idem120,
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Refusals leave DB untouched
    const countBefore = (await rows('SELECT COUNT(*) AS n FROM journal_entries WHERE tenant_id = ?', [tA.tenantId]))[0]!.n;
    const badInputs: Array<[string, string]> = [
      ['151', 'RECEIPT_PAGE_OUT_OF_RANGE'],
      ['300', 'RECEIPT_PAGE_OUT_OF_RANGE'],
      ['910', 'RECEIPT_PAGE_OUT_OF_RANGE'], // another member's book
      ['ABC', 'RECEIPT_PAGE_INVALID'],
      ['120', 'RECEIPT_PAGE_ALREADY_USED'],
    ];
    for (const [slipNumber, expectedCode] of badInputs) {
      const bad = await postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          entryDate: TODAY,
          slipNumber,
          idempotencyKey: key('bad'),
        },
        { now: NOW },
      );
      expect(bad).toMatchObject({ ok: false, code: expectedCode });
    }
    const countAfter = (await rows('SELECT COUNT(*) AS n FROM journal_entries WHERE tenant_id = ?', [tA.tenantId]))[0]!.n;
    expect(countAfter).toBe(countBefore);

    // Concurrency: two simultaneous posts on page 122 -> exactly one succeeds
    const [r1, r2] = await Promise.all([
      postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          entryDate: TODAY,
          slipNumber: '122',
          idempotencyKey: key('race1'),
        },
        { now: NOW },
      ),
      postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          entryDate: TODAY,
          slipNumber: '122',
          idempotencyKey: key('race2'),
        },
        { now: NOW },
      ),
    ]);
    const outcomes = [r1, r2];
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    expect(outcomes.filter((r) => !r.ok)).toEqual([
      expect.objectContaining({ ok: false, code: 'RECEIPT_PAGE_ALREADY_USED' }),
    ]);

    // Pledge payment & goods receive (valued + unvalued) share the exact same resolver
    const pledgeRes = await createPledge(
      tA.adminCtx,
      deps,
      {
        donorId: tA.donorId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 10_000,
        startPeriod: '2026-11',
      },
      { now: NOW },
    );
    expect(pledgeRes.ok).toBe(true);
    if (!pledgeRes.ok) return;

    expect(
      await recordPledgePayment(
        tA.adminCtx,
        deps,
        {
          pledgeId: pledgeRes.data.pledge.id,
          paymentMethodId: tA.cashId,
          amount: 10_000,
          entryDate: TODAY,
          slipNumber: '151',
          idempotencyKey: key('pl-bad'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'RECEIPT_PAGE_OUT_OF_RANGE' });

    const plIdem = key('pl-123');
    const plOk = await recordPledgePayment(
      tA.adminCtx,
      deps,
      {
        pledgeId: pledgeRes.data.pledge.id,
        paymentMethodId: tA.cashId,
        amount: 10_000,
        entryDate: TODAY,
        slipNumber: '১২৩',
        idempotencyKey: plIdem,
      },
      { now: NOW },
    );
    expect(plOk.ok).toBe(true);
    if (!plOk.ok) return;
    expect(plOk.data.entry.slipNumber).toBe('123');
    expect(plOk.data.entry.receiptBookId).toBe(book01.id);

    const plReplay = await recordPledgePayment(
      tA.adminCtx,
      deps,
      {
        pledgeId: pledgeRes.data.pledge.id,
        paymentMethodId: tA.cashId,
        amount: 10_000,
        entryDate: TODAY,
        slipNumber: '123',
        idempotencyKey: plIdem,
      },
      { now: NOW },
    );
    expect(plReplay.ok && plReplay.data.replay).toBe(true);

    // Goods receive: bad page rejected, valued goods page 124 succeeds, unvalued goods page 561 succeeds
    expect(
      await receiveGoods(
        tA.adminCtx,
        deps,
        {
          fundId: tA.gfId,
          headId: tA.donHeadId,
          description: 'Rice',
          unitId: 'sys-unit-kg',
          quantity: '5',
          estimatedValue: 50_000,
          slipNumber: '910',
          entryDate: TODAY,
          idempotencyKey: key('gd-bad'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'RECEIPT_PAGE_OUT_OF_RANGE' });

    const gdIdem = key('gd-124');
    const gdOk = await receiveGoods(
      tA.adminCtx,
      deps,
      {
        fundId: tA.gfId,
        headId: tA.donHeadId,
        description: 'Rice',
        unitId: 'sys-unit-kg',
        quantity: '5',
        estimatedValue: 50_000,
        slipNumber: '১২৪',
        entryDate: TODAY,
        idempotencyKey: gdIdem,
      },
      { now: NOW },
    );
    expect(gdOk.ok).toBe(true);
    if (!gdOk.ok) return;
    expect(gdOk.data.entry.slipNumber).toBe('124');
    expect(gdOk.data.entry.receiptBookId).toBe(book01.id);

    const gdReplay = await receiveGoods(
      tA.adminCtx,
      deps,
      {
        fundId: tA.gfId,
        headId: tA.donHeadId,
        description: 'Rice',
        unitId: 'sys-unit-kg',
        quantity: '5',
        estimatedValue: 50_000,
        slipNumber: '124',
        entryDate: TODAY,
        idempotencyKey: gdIdem,
      },
      { now: NOW },
    );
    expect(gdReplay.ok && gdReplay.data.replay).toBe(true);

    const gdUnvalued = await receiveGoods(
      tA.adminCtx,
      deps,
      {
        fundId: tA.gfId,
        headId: tA.donHeadId,
        description: 'Land memo',
        unitId: 'sys-unit-decimal',
        quantity: '2',
        estimatedValue: null,
        slipNumber: '561',
        entryDate: TODAY,
        idempotencyKey: key('gd-561'),
      },
      { now: NOW },
    );
    expect(gdUnvalued.ok).toBe(true);
    if (!gdUnvalued.ok) return;
    expect(gdUnvalued.data.entry.slipNumber).toBe('561');
    expect(gdUnvalued.data.entry.receiptBookId).toBe(book05.id);

    // Reversal keeps page 120 consumed (paper slip is void, never reused)
    const rev120 = await reverseEntry(
      tA.adminCtx,
      deps,
      { entryId: res120.data.entry.id, reason: 'Wrong amount', idempotencyKey: key('rev120') },
      { now: NOW },
    );
    expect(rev120.ok).toBe(true);
    expect(
      await postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 20_000,
          entryDate: TODAY,
          slipNumber: '120',
          idempotencyKey: key('reuse120'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'RECEIPT_PAGE_ALREADY_USED' });

    // Return book 01 at page 130 and reassign remainder (131..150) to collectorA
    const refreshed = await readRegister(tA.adminCtx, deps);
    const activeAssign01 = refreshed.books.find((b) => b.bookNumber === '01')!.assignments.find((a) => a.status === 'active')!;
    expect(
      await returnBook(tA.adminCtx, deps, {
        assignmentId: activeAssign01.id,
        lastUsedPage: 130,
        verification: activeAssign01.verification,
      }),
    ).toBe('returned');

    // Old holder's idempotent retry on already-posted page 120 STILL replays cleanly after return!
    const postReturnReplay = await postEntry(
      tA.adminCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 20_000,
        entryDate: TODAY,
        slipNumber: '120',
        idempotencyKey: idem120,
      },
      { now: NOW },
    );
    expect(postReturnReplay.ok && postReturnReplay.data.replay).toBe(true);

    // Old holder cannot post new pages on returned book 01
    expect(
      await postEntry(
        tA.adminCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          entryDate: TODAY,
          slipNumber: '128',
          idempotencyKey: key('old128'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'RECEIPT_PAGE_OUT_OF_RANGE' });

    // Reassign remainder (131..150) to collectorA
    expect(await assignBook(tA.adminCtx, deps, { bookId: book01.id, membershipId: tA.collectorCtx.membership.id })).toBe(
      'assigned',
    );
    expect(await loadUserReceiptBookRanges(tA.collectorCtx, deps)).toEqual({
      ranges: { '01': [131, 150] },
      usedPages: [],
    });

    // Collector cannot use <= 130, nor post to an unscoped head (forbidden leaves page 131 unused)
    expect(
      await postEntry(
        tA.collectorCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          entryDate: TODAY,
          slipNumber: '130',
          idempotencyKey: key('col130'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'RECEIPT_PAGE_OUT_OF_RANGE' });

    expect(
      await postEntry(
        tA.collectorCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.officeHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          entryDate: TODAY,
          slipNumber: '131',
          idempotencyKey: key('col-forb'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    const col131 = await postEntry(
      tA.collectorCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 1_000,
        entryDate: TODAY,
        slipNumber: '131',
        idempotencyKey: key('col131'),
      },
      { now: NOW },
    );
    expect(col131.ok).toBe(true);

    // Impersonation: write-elevated Super Admin acting as cashierA uses cashierA's active book (09: 901..950)
    const liveNow = Date.now();
    await exec(
      'INSERT INTO sessions (id,expires_at,token,created_at,updated_at,user_id) VALUES (?,?,?,?,?,?)',
      ['sess-rb-1', liveNow + 600_000, 'tok-rb-sa-1', liveNow, liveNow, tA.superAdminUser.id],
    );
    await exec(
      "INSERT INTO impersonation_sessions (id,actor_user_id,target_user_id,tenant_id,reason,mode,elevated_at,elevation_reason,started_at,expires_at) VALUES (?,?,?,?,?,'write',?,?,?,?)",
      [
        'imp-rb-1',
        tA.superAdminUser.id,
        tA.cashierCtx.user.id,
        tA.tenantId,
        'Support check for receipt book',
        liveNow,
        'Write elevation for receipt book',
        liveNow,
        liveNow + 600_000,
      ],
    );
    const impCtx: Ctx = Object.freeze({
      ...tA.cashierCtx,
      actor: tA.superAdminUser,
      impersonation: {
        id: 'imp-rb-1',
        originalSessionId: 'sess-rb-1',
        mode: 'write' as const,
        expiresAt: new Date(liveNow + 600_000),
      },
    });
    expect(await loadUserReceiptBookRanges(impCtx, deps)).toEqual({
      ranges: { '09': [901, 950] },
      usedPages: [],
    });
    // Cannot use adminA's page 562 while impersonating cashierA
    expect(
      await postEntry(
        impCtx,
        deps,
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 2_000,
          entryDate: TODAY,
          slipNumber: '562',
          idempotencyKey: key('imp562'),
        },
        { now: NOW },
      ),
    ).toMatchObject({ ok: false, code: 'RECEIPT_PAGE_OUT_OF_RANGE' });

    const imp905 = await postEntry(
      impCtx,
      deps,
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 2_000,
        entryDate: TODAY,
        slipNumber: '905',
        idempotencyKey: key('imp905'),
      },
      { now: NOW },
    );
    expect(imp905.ok).toBe(true);
    if (imp905.ok) {
      expect(imp905.data.entry.createdBy).toBe(tA.cashierCtx.user.id);
      expect(imp905.data.entry.actorUserId).toBe(tA.superAdminUser.id);
      expect(imp905.data.entry.receiptBookId).toBe(book09.id);
      expect(imp905.data.entry.slipNumber).toBe('905');
    }
  });
});
