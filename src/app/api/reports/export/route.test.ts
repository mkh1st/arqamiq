/**
 * Integration tests for GET /api/reports/export:
 * - 401 when unauthenticated
 * - 400 when slug missing
 * - 404 when signed in as non-member (cross-tenant isolation)
 * - 403 when collector requests restricted report (fund/head/pledge/goods/transfer)
 * - 200 valid .xlsx stream for allowed reports (collector own-scoped + admin all) + audit row written
 * - 200 valid .xlsx stream + audit row even during read-only impersonation / suspended tenant (CONTEXT §6.3)
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { ensureSystemGoodsUnits, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { todayDhaka } from '@/lib/date';
import { postEntry } from '@/server/ledger/post';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;

let adminA: CtxUser;
let collectorA: CtxUser;
let adminB: CtxUser;
let superAdmin: CtxUser;
let tenantAId: string;
let tenantBId: string;
let slugA: string;

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-rep-exp-'));
  client = createClient({ url: `file:${path.join(dir, 'export.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  await ensureSystemGoodsUnits(db);

  const ts = Date.now();
  adminA = { id: 'u-exp-adm-a', name: 'Export Admin A', mobile: null, email: 'expadma@x.com', locale: 'bn' };
  collectorA = { id: 'u-exp-col-a', name: 'Export Collector A', mobile: null, email: 'expcola@x.com', locale: 'bn' };
  adminB = { id: 'u-exp-adm-b', name: 'Export Admin B', mobile: null, email: 'expadmb@x.com', locale: 'bn' };
  superAdmin = { id: 'u-exp-sa', name: 'Super Admin', mobile: null, email: 'expsa@x.com', locale: 'bn' };

  for (const u of [adminA, collectorA, adminB]) {
    await exec(
      'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
      [u.id, u.name, u.email, ts, ts],
    );
  }
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,1,1,?,?)',
    [superAdmin.id, superAdmin.name, superAdmin.email, ts, ts],
  );

  tenantAId = 'ten-exp-a';
  tenantBId = 'ten-exp-b';
  slugA = 'exp-org-a';

  await exec(
    'INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantAId, slugA, 'Export Org A', 'এক্সপোর্ট প্রতিষ্ঠান ক', '+8801700000021', 'Dhaka', 'active', adminA.id, ts, ts],
  );
  await exec(
    'INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantBId, 'exp-org-b', 'Export Org B', 'এক্সপোর্ট প্রতিষ্ঠান খ', '+8801700000022', 'Dhaka', 'active', adminB.id, ts, ts],
  );

  await seedTenant(db, tenantAId);
  await seedTenant(db, tenantBId);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-exp-adm-a', tenantAId, adminA.id, 'inst_admin', 'active', ts, ts,
      'm-exp-col-a', tenantAId, collectorA.id, 'collector', 'active', ts, ts,
      'm-exp-adm-b', tenantBId, adminB.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  const fundsA = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantAId]);
  const headsA = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantAId]);
  const [cashRow] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantAId]);
  const gfA = String(fundsA.find((f) => f.code === 'GF')!.id);
  const donHeadA = String(headsA.find((h) => h.code === 'DONATION')!.id);
  const salHeadA = String(headsA.find((h) => h.code === 'SALARY')!.id);
  const cashId = String(cashRow!.id);

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [
    tenantAId,
    'm-exp-col-a',
    donHeadA,
  ]);

  const adminCtx = (await resolveCtx(db, adminA, slugA))!;
  const colCtx = (await resolveCtx(db, collectorA, slugA))!;
  const today = todayDhaka();

  // Collector posts own income
  const colIncome = await postEntry(colCtx, { db, client }, {
    type: 'income',
    entryDate: today,
    fundId: gfA,
    headId: donHeadA,
    paymentMethodId: cashId,
    amount: 75000,
    payerName: 'করিম দাতা',
    idempotencyKey: 'exp-col-inc-1',
  });
  expect(colIncome.ok).toBe(true);

  // Admin posts another income + expense (must be hidden from collector's export)
  const admExp = await postEntry(adminCtx, { db, client }, {
    type: 'expense',
    entryDate: today,
    fundId: gfA,
    headId: salHeadA,
    paymentMethodId: cashId,
    amount: 20000,
    payerName: 'স্টাফ',
    idempotencyKey: 'exp-adm-exp-1',
  });
  expect(admExp.ok).toBe(true);
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // temp dir cleanup
  }
});

describe('GET /api/reports/export', () => {
  it('enforces 401/404/403, streams valid xlsx, and writes audit logs even in read-only impersonation', async () => {
    let signedInUser: CtxUser | null = null;
    let impersonatedReadOnly = false;

    vi.resetModules();
    vi.doMock('@/server/auth/session', () => ({ currentUser: async () => signedInUser }));
    vi.doMock('@/server/auth/auth', () => ({ getAuth: () => ({ db, client }) }));
    vi.doMock('@/db/repo', async () => {
      const actual = await vi.importActual<typeof import('@/db/repo')>('@/db/repo');
      return {
        ...actual,
        resolveCtx: async (d: Parameters<typeof actual.resolveCtx>[0], u: CtxUser, s: string): Promise<Ctx | null> => {
          const base = await actual.resolveCtx(d, u, s);
          if (!base || !impersonatedReadOnly) return base;
          return Object.freeze({
            ...base,
            actor: Object.freeze({ ...superAdmin }),
            impersonation: Object.freeze({ id: 'imp-sess-1', mode: 'read_only' }) as unknown as null,
            writable: false,
          });
        },
      };
    });

    const { GET } = await import('@/app/api/reports/export/route');
    const call = (query: string) =>
      GET(new Request(`http://localhost:3000/api/reports/export${query}`, { method: 'GET' }));

    try {
      // 1. 401 unauthenticated
      expect((await call(`?slug=${slugA}&report=fund`)).status).toBe(401);

      // 2. 400 missing slug
      signedInUser = adminA;
      expect((await call('?report=fund')).status).toBe(400);

      // 3. 404 cross-tenant non-member
      signedInUser = adminB;
      expect((await call(`?slug=${slugA}&report=fund`)).status).toBe(404);

      // 4. 403 collector requesting restricted report (fund, head, pledge, goods, transfer)
      signedInUser = collectorA;
      for (const restricted of ['fund', 'head', 'pledge', 'goods', 'transfer']) {
        expect((await call(`?slug=${slugA}&report=${restricted}`)).status).toBe(403);
      }

      // 5. 200 collector requesting allowed cashbook (only own entry included, admin expense excluded!)
      const colRes = await call(`?slug=${slugA}&report=cashbook&range=month&locale=bn`);
      expect(colRes.status).toBe(200);
      expect(colRes.headers.get('content-type')).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(colRes.headers.get('cache-control')).toBe('no-store');
      expect(colRes.headers.get('content-disposition')).toContain('attachment; filename="arqamiq-exp-org-a-cashbook-');

      const colBuf = Buffer.from(await colRes.arrayBuffer());
      expect(colBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

      const colWb = new ExcelJS.Workbook();
      await colWb.xlsx.load(colBuf as unknown as ArrayBuffer);
      const colText = colWb.worksheets[0]!.getSheetValues()
        .flat()
        .filter(Boolean)
        .join(' ');
      expect(colText).toContain('করিম দাতা');
      expect(colText).not.toContain('স্টাফ');

      // 6. 200 admin exporting fund report + audit row recorded
      signedInUser = adminA;
      const admRes = await call(`?slug=${slugA}&report=fund&range=month&locale=bn`);
      expect(admRes.status).toBe(200);
      const admBuf = Buffer.from(await admRes.arrayBuffer());
      const admWb = new ExcelJS.Workbook();
      await admWb.xlsx.load(admBuf as unknown as ArrayBuffer);
      expect(admWb.worksheets[0]!.name).toContain('তহবিলভিত্তিক');

      // 7. 200 + audit row recorded during read-only impersonation AND suspended tenant
      const ts = Date.now();
      await exec(
        'INSERT INTO impersonation_sessions (id,actor_user_id,target_user_id,tenant_id,reason,mode,started_at,expires_at) VALUES (?,?,?,?,?,?,?,?)',
        ['imp-sess-1', superAdmin.id, adminA.id, tenantAId, 'Support audit inspection', 'read', ts, ts + 30 * 60_000],
      );
      impersonatedReadOnly = true;
      await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tenantAId]);
      const impRes = await call(`?slug=${slugA}&report=head&range=month&locale=en`);
      expect(impRes.status).toBe(200);
      await exec("UPDATE tenants SET status = 'active' WHERE id = ?", [tenantAId]);

      const auditRows = await rows(
        "SELECT actor_user_id, effective_user_id, entity_type, entity_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'report.export' ORDER BY created_at ASC",
        [tenantAId],
      );
      expect(auditRows.length).toBeGreaterThanOrEqual(3);
      const lastAudit = auditRows[auditRows.length - 1]!;
      expect(lastAudit.actor_user_id).toBe(superAdmin.id);
      expect(lastAudit.effective_user_id).toBe(adminA.id);
      expect(lastAudit.entity_type).toBe('report');
      expect(lastAudit.entity_id).toBe('head');
      expect(JSON.parse(String(lastAudit.after))).toMatchObject({
        format: 'xlsx',
        report: 'head',
        impersonated: true,
      });
    } finally {
      vi.doUnmock('@/server/auth/session');
      vi.doUnmock('@/server/auth/auth');
      vi.doUnmock('@/db/repo');
      vi.resetModules();
    }
  });
});
