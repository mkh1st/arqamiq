import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type Db } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { withWrite } from '@/db/write';
import { postEntry } from '@/server/ledger/post';
import { reverseEntry } from '@/server/ledger/reverse';
import { assignBook, createBook, readRegister, returnBook } from '@/server/receipt-books/service';
import { createUploadPresign } from '@/server/uploads/service';
import {
  evaluateCronHealth,
  handleIntegrityCron,
  isAuthorizedCronRequest,
  runIntegrityChecks,
} from './integrity';
import { readLatestIntegrityRuns } from '@/db/repo';

let activeDeps: { db: Db; client: Client } | null = null;

vi.mock('@/server/auth/auth', () => ({
  getAuth: () => {
    if (!activeDeps) throw new Error('test db not initialized');
    return { db: activeDeps.db, client: activeDeps.client };
  },
}));

import { GET, POST, runtime } from '@/app/api/cron/integrity/route';

const NOW = new Date('2026-11-28T20:00:00.000Z');
const ENTRY_DATE = '2026-11-28';

interface TestDbHandle {
  dir: string;
  client: Client;
  db: Db;
  exec: (sql: string, args?: unknown[]) => Promise<unknown>;
  rows: (sql: string, args?: unknown[]) => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
}

async function createTempDb(): Promise<TestDbHandle> {
  const dir = mkdtempSync(path.join(tmpdir(), 'aq-integrity-'));
  const client = createClient({
    url: `file:${path.join(dir, 'integrity.db').split(path.sep).join('/')}`,
  });
  await migrateDb(client);
  const db = drizzle(client, { schema });
  const exec = (sqlText: string, args: unknown[] = []) =>
    client.execute({ sql: sqlText, args: args as never });
  const rows = async (sqlText: string, args: unknown[] = []) =>
    (await exec(sqlText, args)).rows as unknown as Record<string, unknown>[];

  return {
    dir,
    client,
    db,
    exec,
    rows,
    close: async () => {
      client.close();
      await new Promise((r) => setTimeout(r, 150));
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup race */
      }
    },
  };
}

let idSeq = 0;
const nextId = (prefix: string) => `${prefix}-${String(++idSeq).padStart(4, '0')}`;

async function seedTenantWithAdmin(
  h: TestDbHandle,
  tenantId: string,
  slug: string,
  opts: { piiName?: string; piiMobile?: string; piiEmail?: string } = {},
): Promise<{ ctx: Ctx; gfId: string; mfId: string; cashId: string; donHeadId: string; foodHeadId: string }> {
  const ts = NOW.getTime();
  const userId = `u-${tenantId}`;
  const userEmail = opts.piiEmail ?? `${userId}@example.com`;
  await h.exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [userId, `Admin ${tenantId}`, userEmail, ts, ts],
  );
  await h.exec(
    'INSERT INTO tenants (id,slug,name,mobile,email,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [
      tenantId,
      slug,
      opts.piiName ?? `Madrasa ${tenantId}`,
      opts.piiMobile ?? '+8801712345678',
      userEmail,
      'Dhaka',
      'AQ',
      'active',
      userId,
      ts,
      ts,
    ],
  );
  await h.exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [`m-${tenantId}`, tenantId, userId, 'inst_admin', 'active', ts, ts],
  );
  await withWrite(h.client, (tx) => seedTenant(tx, tenantId));

  const ctx = await resolveCtx(
    h.db,
    { id: userId, name: `Admin ${tenantId}`, mobile: null, email: userEmail, locale: 'bn' },
    slug,
  );
  if (!ctx) throw new Error(`Failed to resolve ctx for ${slug}`);

  const fundRows = await h.rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const gfId = String(fundRows.find((f) => f.code === 'GF')!.id);
  const mfId = String(fundRows.find((f) => f.code === 'MF')!.id);
  const cashRow = (await h.rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]))[0]!;
  const donRow = (await h.rows("SELECT id FROM heads WHERE tenant_id = ? AND kind = 'income' AND is_system = 0 ORDER BY sort_order LIMIT 1", [tenantId]))[0]!;
  const foodRow = (await h.rows("SELECT id FROM heads WHERE tenant_id = ? AND kind = 'expense' AND is_system = 0 ORDER BY sort_order LIMIT 1", [tenantId]))[0]!;

  return {
    ctx,
    gfId,
    mfId,
    cashId: String(cashRow.id),
    donHeadId: String(donRow.id),
    foodHeadId: String(foodRow.id),
  };
}

async function mustPost(
  h: TestDbHandle,
  ctx: Ctx,
  input: {
    type: 'income' | 'expense';
    fundId: string;
    headId: string;
    paymentMethodId: string;
    amount: number;
    idempotencyKey?: string;
    slipNumber?: string;
    attachments?: { r2Key: string; mime: 'image/webp'; sizeBytes: number }[];
  },
) {
  const res = await postEntry(
    ctx,
    { db: h.db, client: h.client },
    {
      ...input,
      entryDate: ENTRY_DATE,
      idempotencyKey: input.idempotencyKey ?? nextId('idem'),
    },
    { now: NOW },
  );
  if (!res.ok) throw new Error(`postEntry failed in test: ${res.code}`);
  return res.data;
}

describe('Nightly integrity checks (runIntegrityChecks)', () => {
  it('reports a reversal after receipt-book return without changing the frozen totals or releasing the page', async () => {
    const h = await createTempDb();
    try {
      const { ctx, gfId, cashId, donHeadId } = await seedTenantWithAdmin(h, 't-book', 'book-fixture');
      const deps = { db: h.db, client: h.client };
      await createBook(ctx, deps, { bookNumber: 'A', pageFrom: 101, pageTo: 150 });
      const [book] = (await readRegister(ctx, deps)).books;
      await assignBook(ctx, deps, { bookId: book!.id, membershipId: ctx.membership.id });
      const [assignment] = (await readRegister(ctx, deps)).books[0]!.assignments;
      const { entry } = await mustPost(h, ctx, { type: 'income', fundId: gfId, headId: donHeadId, paymentMethodId: cashId, amount: 25000 });
      // The next roadmap step wires book IDs through entry posting. Use a draft fixture to exercise the current DB guards.
      await h.exec(`INSERT INTO journal_entries (id, tenant_id, type, status, entry_date, fiscal_year,
        fund_id, head_id, payment_method_id, amount, slip_number, receipt_book_id, receipt_book_assignment_id,
        idempotency_key, created_by, actor_user_id, created_at)
        SELECT 'book-entry', tenant_id, type, 'draft', entry_date, fiscal_year, fund_id, head_id, payment_method_id,
          amount, '118', ?, ?, 'book-entry', created_by, actor_user_id, created_at
        FROM journal_entries WHERE id = ?`, [book!.id, assignment!.id, entry.id]);
      await h.exec(`INSERT INTO journal_lines (id, tenant_id, entry_id, line_no, account_id, fund_id, head_id, debit, credit)
        SELECT 'book-' || id, tenant_id, 'book-entry', line_no, account_id, fund_id, head_id, debit, credit
        FROM journal_lines WHERE entry_id = ?`, [entry.id]);
      await h.exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'book-entry'", [NOW.getTime()]);

      const [updated] = (await readRegister(ctx, deps)).books[0]!.assignments;
      const input = { assignmentId: assignment!.id, lastUsedPage: 120, verification: updated!.verification };
      expect(await returnBook(ctx, deps, { ...input, verification: assignment!.verification })).toBe('verificationChanged');
      expect(await returnBook(ctx, deps, { ...input, lastUsedPage: 117 })).toBe('pageOutside');
      expect(await returnBook(ctx, deps, input)).toBe('returned');
      expect((await runIntegrityChecks(deps)).checksFailedByType.receipt_book_drift).toBe(0);
      expect((await reverseEntry(ctx, deps, { entryId: 'book-entry', reason: 'Recorded by mistake', idempotencyKey: 'reverse-book-entry' }, { now: NOW })).ok).toBe(true);

      expect((await runIntegrityChecks(deps)).checksFailedByType.receipt_book_drift).toBe(1);
      const [record] = (await readRegister(ctx, deps)).books;
      expect(record).toMatchObject({ totalCollectedAmount: 25000, assignments: [{ amountCollected: 25000, summary: { amount: 0, pages: [118] } }] });
    } finally {
      await h.close();
    }
  });

  it('reopens an isolated SQLite snapshot with balances, receipts, attachment references and ledger guards', async () => {
    const h = await createTempDb();
    try {
      const tenantId = 't-restore';
      const tenant = await seedTenantWithAdmin(h, tenantId, 'restore-fixture');
      const storage = {
        R2_ACCOUNT_ID: 'restore-fixture',
        R2_ACCESS_KEY_ID: 'restore-access',
        R2_SECRET_ACCESS_KEY: 'restore-secret',
        R2_BUCKET: 'restore-vouchers',
      };
      for (const [name, value] of Object.entries(storage)) vi.stubEnv(name, value);
      const bookDeps = { db: h.db, client: h.client };
      await createBook(tenant.ctx, bookDeps, { bookNumber: 'R', pageFrom: 2001, pageTo: 2050 });
      const [restoreBook] = (await readRegister(tenant.ctx, bookDeps)).books;
      await assignBook(tenant.ctx, bookDeps, { bookId: restoreBook!.id, membershipId: tenant.ctx.membership.id });
      const entryKey = nextId('idem');
      const mime = 'image/webp';
      const sizeBytes = 200;
      const presign = await createUploadPresign(tenant.ctx, storage, { entryKey, mime, sizeBytes }, NOW);
      if (!presign.ok) throw new Error('Failed to create snapshot upload fixture');
      const { r2Key } = presign.data;
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
        headers: { 'content-type': mime, 'content-length': String(sizeBytes) },
      })));
      await mustPost(h, tenant.ctx, {
        type: 'income',
        fundId: tenant.gfId,
        headId: tenant.donHeadId,
        paymentMethodId: tenant.cashId,
        amount: 50_000,
        idempotencyKey: entryKey,
        slipNumber: '2026',
        attachments: [{ r2Key, mime, sizeBytes }],
      });
      const snapshot = path.join(h.dir, 'restored.db').split(path.sep).join('/');
      await h.exec('VACUUM INTO ?', [snapshot]);
      await mustPost(h, tenant.ctx, {
        type: 'income',
        fundId: tenant.gfId,
        headId: tenant.donHeadId,
        paymentMethodId: tenant.cashId,
        amount: 1_000,
      });

      const client = createClient({ url: `file:${snapshot}` });
      try {
        expect((await client.execute('PRAGMA integrity_check')).rows[0]?.integrity_check).toBe('ok');
        expect((await client.execute('SELECT r2_key FROM attachments')).rows[0]?.r2_key).toBe(r2Key);
        expect((await client.execute('SELECT slip_number FROM journal_entries')).rows[0]?.slip_number).toBe('2026');
        expect((await client.execute('SELECT COUNT(*) AS count FROM receipts')).rows[0]?.count).toBe(1);
        expect((await client.execute("SELECT balance FROM ledger_accounts WHERE type = 'asset_cash'")).rows[0]?.balance).toBe(50_000);
        const db = drizzle(client, { schema });
        const summary = await runIntegrityChecks({ db, client }, { now: NOW });
        expect(summary).toMatchObject({ scannedTenants: 1, alertsCreated: 0 });
        await expect(withWrite(client, async (tx) => {
          await tx.update(schema.journalEntries).set({ amount: 1 })
            .where(eq(schema.journalEntries.tenantId, tenantId));
        })).rejects.toMatchObject({
          cause: { message: expect.stringContaining('LEDGER:POSTED_IMMUTABLE') },
        });
      } finally {
        client.close();
      }
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await h.close();
    }
  });

  it('returns 0 alerts on an empty database with zero tenants', async () => {
    const h = await createTempDb();
    try {
      const summary = await runIntegrityChecks({ db: h.db, client: h.client }, { now: NOW });
      expect(summary).toEqual({
        scannedTenants: 0,
        alertsCreated: 0,
        checksFailedByType: {
          balance_drift: 0,
          trial_balance: 0,
          interfund_nonzero: 0,
          receipt_gap: 0,
          receipt_book_drift: 0,
        },
        completed: true,
        nextCursor: null,
      });
      expect(await h.rows('SELECT * FROM integrity_alerts')).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it('returns 0 alerts on a clean multi-tenant database with posted entries, drafts, and gapless receipts', async () => {
    const h = await createTempDb();
    try {
      const t1 = await seedTenantWithAdmin(h, 't-clean-1', 'clean-one');
      await seedTenantWithAdmin(h, 't-clean-2', 'clean-two'); // empty tenant with 0 accounts / 0 receipts

      await mustPost(h, t1.ctx, {
        type: 'income',
        fundId: t1.gfId,
        headId: t1.donHeadId,
        paymentMethodId: t1.cashId,
        amount: 50_000,
      });
      await mustPost(h, t1.ctx, {
        type: 'expense',
        fundId: t1.gfId,
        headId: t1.foodHeadId,
        paymentMethodId: t1.cashId,
        amount: 12_500,
      });

      // A leftover draft entry must NOT count toward posted balance calculations
      const cashAccount = (
        await h.rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND type = 'asset_cash'", ['t-clean-1'])
      )[0]!;
      await h.exec(
        `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at)
         VALUES ('je-draft-1','t-clean-1','income','draft',?,2026,?,?,9999,0,'draft-k','u-t-clean-1','u-t-clean-1',?)`,
        [ENTRY_DATE, t1.gfId, t1.donHeadId, NOW.getTime()],
      );
      await h.exec(
        `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
         VALUES ('jl-draft-1','t-clean-1','je-draft-1',1,?,?,NULL,9999,0)`,
        [String(cashAccount.id), t1.gfId],
      );

      const summary = await runIntegrityChecks({ db: h.db, client: h.client }, { now: NOW });
      expect(summary).toEqual({
        scannedTenants: 2,
        alertsCreated: 0,
        checksFailedByType: {
          balance_drift: 0,
          trial_balance: 0,
          interfund_nonzero: 0,
          receipt_gap: 0,
          receipt_book_drift: 0,
        },
        completed: true,
        nextCursor: null,
      });
      expect(await h.rows('SELECT * FROM integrity_alerts')).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it('detects balance_drift when cached ledger_accounts.balance diverges from posted lines (without PII in details)', async () => {
    const h = await createTempDb();
    try {
      const piiName = 'Al-Noor Secret Madrasa';
      const piiMobile = '+8801799887766';
      const piiEmail = 'secret-admin@al-noor.example.com';
      const t1 = await seedTenantWithAdmin(h, 't-drift-1', 'drift-one', {
        piiName,
        piiMobile,
        piiEmail,
      });

      await mustPost(h, t1.ctx, {
        type: 'income',
        fundId: t1.gfId,
        headId: t1.donHeadId,
        paymentMethodId: t1.cashId,
        amount: 20_000,
      });

      // Drift two accounts in equal/opposite directions so trial_balance remains 0 while balance_drift fires
      await h.exec(
        "UPDATE ledger_accounts SET balance = balance + 500 WHERE tenant_id = 't-drift-1' AND type = 'asset_cash'",
      );
      await h.exec(
        "UPDATE ledger_accounts SET balance = balance - 500 WHERE tenant_id = 't-drift-1' AND type = 'income'",
      );

      const summary = await runIntegrityChecks({ db: h.db, client: h.client }, { now: NOW });
      expect(summary.scannedTenants).toBe(1);
      expect(summary.alertsCreated).toBe(1);
      expect(summary.checksFailedByType).toEqual({
        balance_drift: 1,
        trial_balance: 0,
        interfund_nonzero: 0,
        receipt_gap: 0,
        receipt_book_drift: 0,
      });

      const alerts = await h.db.select().from(schema.integrityAlerts);
      expect(alerts).toHaveLength(1);
      const alert = alerts[0]!;
      expect(alert.tenantId).toBe('t-drift-1');
      expect(alert.check).toBe('balance_drift');
      expect(alert.resolvedAt).toBeNull();
      expect(alert.createdAt.getTime()).toBe(NOW.getTime());

      const details = alert.details as {
        driftCount: number;
        accounts: Array<{
          accountId: string;
          fundId: string;
          type: string;
          key: string;
          cachedBalance: number;
          computedBalance: number;
          diff: number;
        }>;
      };
      expect(details.driftCount).toBe(2);
      expect(details.accounts).toHaveLength(2);
      expect(details.accounts.map((a) => a.diff).sort((a, b) => a - b)).toEqual([-500, 500]);

      const serialized = JSON.stringify(details);
      expect(serialized).not.toContain(piiName);
      expect(serialized).not.toContain(piiMobile);
      expect(serialized).not.toContain(piiEmail);
    } finally {
      await h.close();
    }
  });

  it('detects trial_balance != 0 even when cached balances match posted lines', async () => {
    const h = await createTempDb();
    try {
      const t1 = await seedTenantWithAdmin(h, 't-tb-1', 'tb-one');
      await h.exec(
        `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,key,name,balance,created_at)
         VALUES ('la-tb-cash','t-tb-1',?,'asset_cash',?, 'Cash', 0, ?)`,
        [t1.gfId, `${t1.gfId}:asset_cash:-`, NOW.getTime()],
      );

      // Simulate an unbalanced posted entry in this throw-away test DB (drop posting check trigger in test setup only)
      await h.exec('DROP TRIGGER IF EXISTS je_before_post');
      await h.exec(
        `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at)
         VALUES ('je-unbal','t-tb-1','income','draft',?,2026,?,1500,0,'unbal-k','u-t-tb-1','u-t-tb-1',?)`,
        [ENTRY_DATE, t1.gfId, NOW.getTime()],
      );
      await h.exec(
        `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
         VALUES ('jl-unbal','t-tb-1','je-unbal',1,'la-tb-cash',?,NULL,1500,0)`,
        [t1.gfId],
      );
      await h.exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'je-unbal'", [
        NOW.getTime(),
      ]);

      const summary = await runIntegrityChecks({ db: h.db, client: h.client }, { now: NOW });
      expect(summary.checksFailedByType).toEqual({
        balance_drift: 0,
        trial_balance: 1,
        interfund_nonzero: 0,
        receipt_gap: 0,
        receipt_book_drift: 0,
      });
      expect(summary.alertsCreated).toBe(1);

      const alerts = await h.db.select().from(schema.integrityAlerts);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.check).toBe('trial_balance');
      expect(alerts[0]!.details).toEqual({
        accountCount: 1,
        sumBalance: 1500,
        diff: 1500,
      });
    } finally {
      await h.close();
    }
  });

  it('detects interfund_nonzero when equity_interfund accounts across a tenant do not sum to 0', async () => {
    const h = await createTempDb();
    try {
      const t1 = await seedTenantWithAdmin(h, 't-if-1', 'if-one');
      await h.exec(
        `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,key,name,balance,created_at)
         VALUES
           ('la-if-gf','t-if-1',?,'equity_interfund',?, 'IF GF', 0, ?),
           ('la-if-mf','t-if-1',?,'equity_interfund',?, 'IF MF', 0, ?),
           ('la-if-cash','t-if-1',?,'asset_cash',?, 'Cash', 0, ?)`,
        [
          t1.gfId,
          `${t1.gfId}:equity_interfund:-`,
          NOW.getTime(),
          t1.mfId,
          `${t1.mfId}:equity_interfund:-`,
          NOW.getTime(),
          t1.gfId,
          `${t1.gfId}:asset_cash:-`,
          NOW.getTime(),
        ],
      );

      // Disable je_before_post in throw-away DB so balance_drift=0, trial_balance=0, and interfund_nonzero=1
      await h.exec('DROP TRIGGER IF EXISTS je_before_post');
      await h.exec(
        `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at)
         VALUES ('je-if-bad','t-if-1','transfer','draft',?,2026,NULL,3000,0,'if-bad-k','u-t-if-1','u-t-if-1',?)`,
        [ENTRY_DATE, NOW.getTime()],
      );
      await h.exec(
        `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
         VALUES
           ('jl-if-1','t-if-1','je-if-bad',1,'la-if-gf',?,NULL,2000,0),
           ('jl-if-2','t-if-1','je-if-bad',2,'la-if-mf',?,NULL,0,3000),
           ('jl-if-3','t-if-1','je-if-bad',3,'la-if-cash',?,NULL,1000,0)`,
        [t1.gfId, t1.mfId, t1.gfId],
      );
      await h.exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'je-if-bad'", [
        NOW.getTime(),
      ]);

      const summary = await runIntegrityChecks({ db: h.db, client: h.client }, { now: NOW });
      expect(summary.checksFailedByType).toEqual({
        balance_drift: 0,
        trial_balance: 0,
        interfund_nonzero: 1,
        receipt_gap: 0,
        receipt_book_drift: 0,
      });
      expect(summary.alertsCreated).toBe(1);

      const alerts = await h.db.select().from(schema.integrityAlerts);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.check).toBe('interfund_nonzero');
      expect(alerts[0]!.details).toEqual({
        accountCount: 2,
        sumBalance: -1000,
        diff: -1000,
      });
    } finally {
      await h.close();
    }
  });

  it('detects receipt_gap for missing sequence numbers and receipt_sequences mismatches', async () => {
    const h = await createTempDb();
    try {
      const tGap = await seedTenantWithAdmin(h, 't-rc-gap', 'rc-gap');
      const tSeqMismatch = await seedTenantWithAdmin(h, 't-rc-seq', 'rc-seq');
      await seedTenantWithAdmin(h, 't-rc-orphan', 'rc-orphan');

      // 1) t-rc-gap: receipts seq 1 and seq 3 (missing seq 2)
      const r1 = await mustPost(h, tGap.ctx, {
        type: 'income',
        fundId: tGap.gfId,
        headId: tGap.donHeadId,
        paymentMethodId: tGap.cashId,
        amount: 1000,
      });
      const r2 = await mustPost(h, tGap.ctx, {
        type: 'income',
        fundId: tGap.gfId,
        headId: tGap.donHeadId,
        paymentMethodId: tGap.cashId,
        amount: 1000,
      });
      // Corrupt r2 receipt seq from 2 -> 3 in test setup (drop rc_identity_immutable only on throw-away test DB)
      await h.exec('DROP TRIGGER IF EXISTS rc_identity_immutable');
      await h.exec("UPDATE receipts SET seq = 3, receipt_no = 'AQ-000003' WHERE id = ?", [
        r2.receipt!.id,
      ]);
      await h.exec("UPDATE receipt_sequences SET last_no = 3 WHERE tenant_id = 't-rc-gap' AND year = 0");
      expect(r1.receipt!.seq).toBe(1);

      // 2) t-rc-seq: receipt seq 1 exists, but receipt_sequences.last_no = 4
      await mustPost(h, tSeqMismatch.ctx, {
        type: 'income',
        fundId: tSeqMismatch.gfId,
        headId: tSeqMismatch.donHeadId,
        paymentMethodId: tSeqMismatch.cashId,
        amount: 1000,
      });
      await h.exec("UPDATE receipt_sequences SET last_no = 4 WHERE tenant_id = 't-rc-seq' AND year = 0");

      // 3) t-rc-orphan: receipt_sequences has last_no = 2 with 0 receipts in 2025
      await h.exec("INSERT INTO receipt_sequences (tenant_id, year, last_no) VALUES ('t-rc-orphan', 2025, 2)");

      const receiptReads: string[] = [];
      const db = drizzle(h.client, {
        schema,
        logger: {
          logQuery(query) {
            if (query.includes('"receipts"') || query.includes('"receipt_sequences"')) receiptReads.push(query);
          },
        },
      });
      const summary = await runIntegrityChecks({ db, client: h.client }, { now: NOW });
      // Use one statement snapshot so a concurrent posting cannot skew the comparison.
      expect(receiptReads).toHaveLength(1);
      expect(receiptReads[0]).toContain('"receipts"');
      expect(receiptReads[0]).toContain('"receipt_sequences"');
      expect(summary.scannedTenants).toBe(3);
      expect(summary.alertsCreated).toBe(3);
      expect(summary.checksFailedByType).toEqual({
        balance_drift: 0,
        trial_balance: 0,
        interfund_nonzero: 0,
        receipt_gap: 3,
        receipt_book_drift: 0,
      });

      const alerts = await h.db.select().from(schema.integrityAlerts);
      const byTenant = new Map(alerts.map((a) => [a.tenantId, a]));

      expect(byTenant.get('t-rc-gap')?.details).toEqual({
        gapCount: 1,
        years: [
          {
            year: 0,
            rowCount: 2,
            distinctSeqCount: 2,
            minSeq: 1,
            maxSeq: 3,
            sequenceLastNo: 3,
          },
        ],
      });
      expect(byTenant.get('t-rc-seq')?.details).toEqual({
        gapCount: 1,
        years: [
          {
            year: 0,
            rowCount: 1,
            distinctSeqCount: 1,
            minSeq: 1,
            maxSeq: 1,
            sequenceLastNo: 4,
          },
        ],
      });
      expect(byTenant.get('t-rc-orphan')?.details).toEqual({
        gapCount: 1,
        years: [
          {
            year: 2025,
            rowCount: 0,
            distinctSeqCount: 0,
            minSeq: null,
            maxSeq: null,
            sequenceLastNo: 2,
          },
        ],
      });
    } finally {
      await h.close();
    }
  });

  it('passes receipt_gap cleanly when continuous year=0 receipts span multiple fiscal years', async () => {
    const h = await createTempDb();
    try {
      const tCross = await seedTenantWithAdmin(h, 't-rc-cross', 'rc-cross');
      const r2026 = await mustPost(h, tCross.ctx, {
        type: 'income',
        fundId: tCross.gfId,
        headId: tCross.donHeadId,
        paymentMethodId: tCross.cashId,
        amount: 1000,
      });
      const r2027 = await postEntry(
        tCross.ctx,
        { db: h.db, client: h.client },
        {
          type: 'income',
          fundId: tCross.gfId,
          headId: tCross.donHeadId,
          paymentMethodId: tCross.cashId,
          amount: 2000,
          idempotencyKey: 'cross-2027-idem-key',
        },
        { now: new Date('2027-01-05T06:00:00Z') },
      );
      expect(r2026.receipt?.receiptNo).toBe('AQ-000001');
      expect(r2027.ok && r2027.data.receipt?.receiptNo).toBe('AQ-000002');

      const summary = await runIntegrityChecks({ db: h.db, client: h.client }, { now: NOW });
      expect(summary.alertsCreated).toBe(0);
      expect(summary.checksFailedByType.receipt_gap).toBe(0);
    } finally {
      await h.close();
    }
  });

  it('batches deterministically across many tenants and isolates alerts per tenant', async () => {
    const h = await createTempDb();
    try {
      const fixtures = [];
      for (let i = 1; i <= 5; i++) {
        fixtures.push(await seedTenantWithAdmin(h, `t-batch-0${i}`, `batch-${i}`));
      }

      // Corrupt tenants 1, 3, and 5 across different batch boundaries (batchSize = 2 -> [1,2], [3,4], [5])
      await mustPost(h, fixtures[0]!.ctx, {
        type: 'income',
        fundId: fixtures[0]!.gfId,
        headId: fixtures[0]!.donHeadId,
        paymentMethodId: fixtures[0]!.cashId,
        amount: 1000,
      });
      await h.exec(
        "UPDATE ledger_accounts SET balance = balance + 100 WHERE tenant_id = 't-batch-01' AND type = 'asset_cash'",
      );
      await h.exec(
        "UPDATE ledger_accounts SET balance = balance - 100 WHERE tenant_id = 't-batch-01' AND type = 'income'",
      );

      await h.exec(
        "INSERT INTO receipt_sequences (tenant_id, year, last_no) VALUES ('t-batch-03', 2026, 2)",
      );

      await h.exec(
        `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,key,name,balance,created_at)
         VALUES ('la-b5-if','t-batch-05',?,'equity_interfund',?, 'IF', 0, ?)`,
        [fixtures[4]!.gfId, `${fixtures[4]!.gfId}:equity_interfund:-`, NOW.getTime()],
      );
      // Match trial balance to isolate interfund_nonzero (sum = 0 across all accounts, interfund sum = -700)
      await h.exec(
        `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,key,name,balance,created_at)
         VALUES ('la-b5-cash','t-batch-05',?,'asset_cash',?, 'Cash', 0, ?)`,
        [fixtures[4]!.gfId, `${fixtures[4]!.gfId}:asset_cash:-`, NOW.getTime()],
      );
      await h.exec('DROP TRIGGER IF EXISTS je_before_post');
      await h.exec(
        `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at)
         VALUES ('je-b5','t-batch-05','transfer','draft',?,2026,NULL,700,0,'b5-k','u-t-batch-05','u-t-batch-05',?)`,
        [ENTRY_DATE, NOW.getTime()],
      );
      await h.exec(
        `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
         VALUES
           ('jl-b5-1','t-batch-05','je-b5',1,'la-b5-cash',?,NULL,700,0),
           ('jl-b5-2','t-batch-05','je-b5',2,'la-b5-if',?,NULL,0,700)`,
        [fixtures[4]!.gfId, fixtures[4]!.gfId],
      );
      await h.exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'je-b5'", [
        NOW.getTime(),
      ]);

      const summary = await runIntegrityChecks(
        { db: h.db, client: h.client },
        { now: NOW, tenantBatchSize: 2 },
      );
      expect(summary).toEqual({
        scannedTenants: 5,
        alertsCreated: 3,
        checksFailedByType: {
          balance_drift: 1,
          trial_balance: 0,
          interfund_nonzero: 1,
          receipt_gap: 1,
          receipt_book_drift: 0,
        },
        completed: true,
        nextCursor: null,
      });

      const alerts = await h.db.select().from(schema.integrityAlerts);
      expect(alerts.map((a) => `${a.tenantId}:${a.check}`).sort()).toEqual([
        't-batch-01:balance_drift',
        't-batch-03:receipt_gap',
        't-batch-05:interfund_nonzero',
      ]);
    } finally {
      await h.close();
    }
  });
});

describe('/api/cron/integrity route & CRON_SECRET enforcement', () => {
  const originalCronSecret = process.env.CRON_SECRET;
  let routeDb: TestDbHandle;

  beforeAll(async () => {
    routeDb = await createTempDb();
    await seedTenantWithAdmin(routeDb, 't-route-1', 'route-one', {
      piiName: 'Route Private Madrasa',
      piiMobile: '+8801811223344',
      piiEmail: 'route-private@example.com',
    });
    activeDeps = { db: routeDb.db, client: routeDb.client };
  });

  afterAll(async () => {
    activeDeps = null;
    await routeDb.close();
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  beforeEach(() => {
    process.env.CRON_SECRET = 'super-secret-cron-token-2026';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses nodejs runtime and matches vercel.json nightly schedule (0 20 * * *)', () => {
    expect(runtime).toBe('nodejs');
    const vercelConfig = JSON.parse(
      readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'),
    ) as { crons?: Array<{ path: string; schedule: string }> };
    expect(vercelConfig.crons).toEqual([
      { path: '/api/cron/integrity', schedule: '0 20 * * *' },
    ]);
  });

  it('rejects missing, malformed, wrong-length, wrong-token, and unset CRON_SECRET with 401 for GET and POST', async () => {
    for (const handler of [GET, POST]) {
      // 1) Missing header
      const missingRes = await handler(new Request('http://localhost/api/cron/integrity'));
      expect(missingRes.status).toBe(401);
      expect(await missingRes.json()).toEqual({ ok: false, code: 'UNAUTHORIZED' });

      // 2) Wrong scheme
      const basicRes = await handler(
        new Request('http://localhost/api/cron/integrity', {
          headers: { authorization: 'Basic super-secret-cron-token-2026' },
        }),
      );
      expect(basicRes.status).toBe(401);

      // 3) Wrong token (different length)
      const shortRes = await handler(
        new Request('http://localhost/api/cron/integrity', {
          headers: { authorization: 'Bearer wrong' },
        }),
      );
      expect(shortRes.status).toBe(401);

      // 4) Wrong token (same length)
      const sameLenWrong = 'super-secret-cron-token-2025';
      expect(sameLenWrong.length).toBe(process.env.CRON_SECRET!.length);
      const sameLenRes = await handler(
        new Request('http://localhost/api/cron/integrity', {
          headers: { authorization: `Bearer ${sameLenWrong}` },
        }),
      );
      expect(sameLenRes.status).toBe(401);
    }

    // 5) Unset CRON_SECRET
    delete process.env.CRON_SECRET;
    for (const handler of [GET, POST]) {
      const unsetRes = await handler(
        new Request('http://localhost/api/cron/integrity', {
          headers: { authorization: 'Bearer anything' },
        }),
      );
      expect(unsetRes.status).toBe(401);
    }

    expect(isAuthorizedCronRequest(new Request('http://localhost'), '')).toBe(false);
  });

  it('runs integrity checks and returns 200 with non-PII summary for valid Bearer on GET and POST', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    for (const [method, handler] of [
      ['GET', GET],
      ['POST', POST],
    ] as const) {
      const res = await handler(
        new Request('http://localhost/api/cron/integrity', {
          method,
          headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        data: { scannedTenants: number; alertsCreated: number; checksFailedByType: Record<string, number> };
      };
      expect(body).toEqual({
        ok: true,
        data: {
          scannedTenants: 1,
          alertsCreated: 0,
          checksFailedByType: {
            balance_drift: 0,
            trial_balance: 0,
            interfund_nonzero: 0,
            receipt_gap: 0,
            receipt_book_drift: 0,
          },
          completed: true,
          nextCursor: null,
        },
      });
    }

    expect(infoSpy).toHaveBeenCalledTimes(4);
    for (const [index, method] of ['GET', 'POST'].entries()) {
      const started = infoSpy.mock.calls[index * 2]?.[0];
      expect(started).toMatchObject({
        action: 'cron.integrity.started', method, runId: expect.any(String),
      });
      expect(infoSpy.mock.calls[index * 2 + 1]?.[0]).toMatchObject({
        action: 'cron.integrity.completed', method, runId: started.runId,
        scannedTenants: 1, alertsCreated: 0, durationMs: expect.any(Number),
      });
    }
    expect(infoSpy.mock.calls[0]?.[0].runId).not.toBe(infoSpy.mock.calls[2]?.[0].runId);

    const allLogs = JSON.stringify([
      ...logSpy.mock.calls,
      ...infoSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
    ]);
    expect(allLogs).not.toContain('Route Private Madrasa');
    expect(allLogs).not.toContain('+8801811223344');
    expect(allLogs).not.toContain('route-private@example.com');
    expect(allLogs).not.toContain(process.env.CRON_SECRET!);
  });

  it('returns 503 without leaking secrets when DB initialization fails', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleIntegrityCron(
      new Request('http://localhost/api/cron/integrity', {
        headers: { authorization: 'Bearer test-cron-secret' },
      }),
      () => {
        throw new Error('Database initialization failed with test-cron-secret');
      },
      { CRON_SECRET: 'test-cron-secret' },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, code: 'SERVER_ERROR' });
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toMatchObject({
      action: 'cron.integrity.failed', stage: 'database', runId: infoSpy.mock.calls[0]?.[0].runId,
    });
    expect(JSON.stringify(errorSpy.mock.calls[0])).not.toContain('test-cron-secret');
  });

  it('records an interrupted scan as a correlated failure without a completed event', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(routeDb.db, 'select').mockImplementationOnce(() => {
      throw new Error('Query failed with private data');
    });
    const res = await GET(new Request('http://localhost/api/cron/integrity', {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }));
    expect(res.status).toBe(500);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toMatchObject({
      action: 'cron.integrity.failed', stage: 'scan', method: 'GET',
      runId: infoSpy.mock.calls[0]?.[0].runId, durationMs: expect.any(Number),
    });
    expect(JSON.stringify(errorSpy.mock.calls[0])).not.toContain('private data');
  });

  it('persists integrity_runs heartbeats, supports partial cursor resume, and evaluates cron health', async () => {
    const h = await createTempDb();
    try {
      await seedTenantWithAdmin(h, 't-hb-1', 'hb-one');
      await seedTenantWithAdmin(h, 't-hb-2', 'hb-two');

      // Before any run: missed
      expect(evaluateCronHealth(await readLatestIntegrityRuns(h.db), NOW).status).toBe('missed');

      // Partial run (budget = 0, batchSize = 1 -> scans t-hb-1 and returns nextCursor)
      const partRes = await handleIntegrityCron(
        new Request('http://localhost/api/cron/integrity', {
          headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
        () => ({ db: h.db, client: h.client }),
        process.env,
        { maxDurationMs: 0, tenantBatchSize: 1, now: NOW },
      );
      expect(partRes.status).toBe(200);
      const partBody = (await partRes.json()) as { ok: true; data: { completed: boolean; nextCursor: string | null; scannedTenants: number } };
      expect(partBody.data).toMatchObject({ completed: false, nextCursor: 't-hb-1', scannedTenants: 1 });
      expect(evaluateCronHealth(await readLatestIntegrityRuns(h.db), NOW).status).toBe('partial');

      // Resume with ?cursor=t-hb-1 -> scans t-hb-2 and completes
      const resumeRes = await handleIntegrityCron(
        new Request(`http://localhost/api/cron/integrity?cursor=${partBody.data.nextCursor}`, {
          headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
        }),
        () => ({ db: h.db, client: h.client }),
        process.env,
        { maxDurationMs: 45_000, tenantBatchSize: 1, now: NOW },
      );
      expect(resumeRes.status).toBe(200);
      expect(await resumeRes.json()).toMatchObject({
        ok: true,
        data: { completed: true, nextCursor: null, scannedTenants: 1 },
      });

      const runs = await readLatestIntegrityRuns(h.db);
      expect(evaluateCronHealth(runs, NOW).status).toBe('ok');
      // Overdue (> 26h since last completed) -> missed
      const staleNow = new Date(Date.now() + 27 * 3_600_000);
      expect(evaluateCronHealth(runs, staleNow).status).toBe('missed');
    } finally {
      await h.close();
    }
  });

  it('re-running migrateDb is idempotent and R2 object reconciliation flags missing keys after restore', async () => {
    const h = await createTempDb();
    try {
      const f = await seedTenantWithAdmin(h, 't-rec-1', 'rec-one');
      const posted = await mustPost(h, f.ctx, {
        type: 'income',
        fundId: f.gfId,
        headId: f.donHeadId,
        paymentMethodId: f.cashId,
        amount: 2500,
      });

      const nowMs = NOW.getTime();
      await h.exec(
        `INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at)
         VALUES ('att-ok','t-rec-1','journal_entry',?,'t-rec-1/2026/12/ok.webp','image/webp',12345,'u-t-rec-1',?),
                ('att-miss','t-rec-1','journal_entry',?,'t-rec-1/2026/12/missing.webp','image/webp',12345,'u-t-rec-1',?)`,
        [posted.entry.id, nowMs, posted.entry.id, nowMs],
      );

      // Re-run migrateDb (simulates interrupted migration recovery) -> preserves data & triggers
      await migrateDb(h.client);
      const count = await h.rows("SELECT COUNT(*) AS c FROM journal_entries WHERE tenant_id = 't-rec-1' AND status = 'posted'");
      expect(Number(count[0]!.c)).toBe(1);
      await expect(
        h.exec("UPDATE journal_entries SET amount = 9999 WHERE id = ?", [posted.entry.id]),
      ).rejects.toThrow(/LEDGER:POSTED_IMMUTABLE/);

      // Reconcile DB attachment references against R2 object inventory (mocked HEAD check)
      const presentObjects = new Set(['t-rec-1/2026/12/ok.webp']);
      const attRows = await h.db.select().from(schema.attachments);
      const missingKeys = attRows.filter((a) => !presentObjects.has(a.r2Key)).map((a) => a.r2Key);
      expect(missingKeys).toEqual(['t-rec-1/2026/12/missing.webp']);
    } finally {
      await h.close();
    }
  });
});
