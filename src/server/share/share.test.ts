import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ctx, Db, Role } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { migrateDb } from '@/db/migrate';
import { ulid } from '@/lib/ulid';
import { AuthzError } from '@/server/auth/rbac';
import { LedgerError } from '@/server/ledger/errors';
import { postEntry } from '@/server/ledger/post';
import { ALL_MODULES_ENABLED } from '@/server/tenants/presets';
import { getPublicReceiptByToken, getTenantReceiptById } from '@/server/ledger/receipts';
import { recordShareAudit } from './audit';
import { listShareRecipients } from './recipients';

let dir: string;
let client: Client;
let db: Db;

interface TenantFixture {
  tenantId: string;
  slug: string;
  adminId: string;
  collectorId: string;
  donorId: string;
  donorMobile: string;
  fundId: string;
  headId: string;
  pmId: string;
  receiptId: string;
  receiptNo: string;
  shareToken: string;
}

let tA: TenantFixture;
let tB: TenantFixture;

function makeCtx(t: TenantFixture, userId: string, role: Role, opts?: { status?: 'active' | 'suspended'; writable?: boolean }): Ctx {
  const status = opts?.status ?? 'active';
  const writable = opts?.writable ?? status === 'active';
  return Object.freeze<Ctx>({
    user: { id: userId, name: 'Test User', mobile: null, email: null, locale: 'bn' },
    actor: { id: userId, name: 'Actor', mobile: null, email: null, locale: 'bn' },
    tenant: {
      id: t.tenantId,
      slug: t.slug,
      name: 'Org',
      nameBn: null,
      type: 'madrasah',
      receiptPrefix: 'AQ',
      defaultLocale: 'bn',
      status,
      modules: ALL_MODULES_ENABLED,
    },
    membership: { id: userId, role, status: 'active' },
    role,
    impersonation: null,
    writable,
  });
}

async function setupTenant(tag: string, donorMobile: string): Promise<TenantFixture> {
  const tenantId = ulid();
  const slug = `share-org-${tag.toLowerCase()}`;
  const adminId = ulid();
  const collectorId = ulid();
  const donorId = ulid();
  const ts = Date.now();
  const orgMobile = `+880160000000${tag === 'A' ? '1' : '2'}`;

  await db.insert(schema.users).values([
    { id: adminId, name: `Admin ${tag}`, email: `admin-${tag}@example.com`, mobile: `+880170000000${tag === 'A' ? '1' : '2'}`, emailVerified: false, isSuperAdmin: false, isActive: true },
    { id: collectorId, name: `Collector ${tag}`, email: `coll-${tag}@example.com`, mobile: `+880180000000${tag === 'A' ? '1' : '2'}`, emailVerified: false, isSuperAdmin: false, isActive: true },
  ]);

  await db.insert(schema.tenants).values({
    id: tenantId,
    slug,
    name: `Org ${tag}`,
    nameBn: `প্রতিষ্ঠান ${tag}`,
    mobile: orgMobile,
    address: 'Dhaka',
    receiptPrefix: 'AQ',
    status: 'active',
    createdBy: adminId,
  });

  await db.insert(schema.memberships).values([
    { id: adminId, tenantId, userId: adminId, role: 'inst_admin', status: 'active' },
    { id: collectorId, tenantId, userId: collectorId, role: 'collector', status: 'active' },
  ]);

  await seedTenant(db, tenantId);

  const funds = (await client.execute({ sql: 'SELECT id FROM funds WHERE tenant_id = ? LIMIT 1', args: [tenantId] })).rows;
  const heads = (await client.execute({ sql: "SELECT id FROM heads WHERE tenant_id = ? AND kind = 'income' LIMIT 1", args: [tenantId] })).rows;
  const pms = (await client.execute({ sql: 'SELECT id FROM payment_methods WHERE tenant_id = ? LIMIT 1', args: [tenantId] })).rows;

  const fundId = String(funds[0]!.id);
  const headId = String(heads[0]!.id);
  const pmId = String(pms[0]!.id);

  await db.insert(schema.donors).values([
    {
      id: donorId,
      tenantId,
      donorCode: `D${tag}${ts.toString(36).slice(-6).toUpperCase()}`,
      name: `Donor ${tag}`,
      mobile: donorMobile,
      pinHash: 'should_never_be_returned_hash',
      isActive: true,
      createdBy: adminId,
    },
    {
      id: ulid(),
      tenantId,
      donorCode: `DINACT${tag}`,
      name: `Inactive Donor ${tag}`,
      mobile: '01799998888',
      isActive: false,
      createdBy: adminId,
    },
  ]);

  const adminCtx: Ctx = {
    user: { id: adminId, name: `Admin ${tag}`, mobile: null, email: null, locale: 'bn' },
    actor: { id: adminId, name: `Admin ${tag}`, mobile: null, email: null, locale: 'bn' },
    tenant: {
      id: tenantId,
      slug,
      name: `Org ${tag}`,
      nameBn: null,
      type: 'madrasah',
      receiptPrefix: 'AQ',
      defaultLocale: 'bn',
      status: 'active',
      modules: ALL_MODULES_ENABLED,
    },
    membership: { id: adminId, role: 'inst_admin', status: 'active' },
    role: 'inst_admin',
    impersonation: null,
    writable: true,
  };

  const posted = await postEntry(adminCtx, { db, client }, {
    type: 'income',
    isInKind: false,
    fundId,
    headId,
    paymentMethodId: pmId,
    amount: 50_000,
    entryDate: '2026-11-27',
    donorId,
    idempotencyKey: `share-test-${tag}-${ts}`,
  }, { now: new Date('2026-11-27T06:00:00Z') });
  if (!posted.ok || !posted.data.receipt) throw new Error('postEntry fixture failed');

  return {
    tenantId,
    slug,
    adminId,
    collectorId,
    donorId,
    donorMobile,
    fundId,
    headId,
    pmId,
    receiptId: posted.data.receipt.id,
    receiptNo: posted.data.receipt.receiptNo,
    shareToken: posted.data.receipt.shareToken,
  };
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-share-'));
  client = createClient({ url: `file:${path.join(dir, 'share.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('A', '01711223344');
  tB = await setupTenant('B', '01855667788');
});

afterAll(() => {
  try {
    client?.close();
  } catch {
    // ignore close error on teardown
  }
  try {
    if (dir) rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows libsql holds brief lock on temp WAL file after close
  }
});

describe('share recipients tenant isolation & secret omission', () => {
  it('returns only active donors of caller tenant with E.164 whatsappPhone and zero secrets', async () => {
    const ctxA = makeCtx(tA, tA.collectorId, 'collector');
    const listA = await listShareRecipients(ctxA, { db, client });
    expect(listA).toHaveLength(1);
    expect(listA[0]).toMatchObject({
      id: tA.donorId,
      kind: 'donor',
      name: 'Donor A',
      whatsappPhone: '8801711223344',
    });
    expect(JSON.stringify(listA)).not.toContain('should_never_be_returned_hash');
    expect(JSON.stringify(listA)).not.toContain('Donor B');

    const ctxB = makeCtx(tB, tB.adminId, 'inst_admin');
    const listB = await listShareRecipients(ctxB, { db, client });
    expect(listB).toHaveLength(1);
    expect(listB[0]!.id).toBe(tB.donorId);
    expect(listB[0]!.whatsappPhone).toBe('8801855667788');
  });

  it('exposes donorMobile on staff TenantReceiptDto only, never on PublicReceiptDto', async () => {
    const ctxA = makeCtx(tA, tA.adminId, 'inst_admin');
    const staffDto = await getTenantReceiptById(ctxA, { db, client }, tA.receiptId);
    expect(staffDto?.donorMobile).toBe('01711223344');

    const publicDto = await getPublicReceiptByToken(db, tA.shareToken);
    expect(publicDto).not.toBeNull();
    expect(JSON.stringify(publicDto)).not.toContain('01711223344');
    expect(JSON.stringify(publicDto)).not.toContain('8801711223344');
    expect((publicDto as unknown as Record<string, unknown>).donorMobile).toBeUndefined();
  });
});

describe('share audit logging & RBAC', () => {
  it('writes share.whatsapp audit with receipt/count and refuses extra message body fields', async () => {
    const ctxA = makeCtx(tA, tA.adminId, 'inst_admin');

    const res = await recordShareAudit(ctxA, { db, client }, {
      channel: 'whatsapp_link',
      receiptId: tA.receiptId,
      recipientCount: 1,
      templateKey: 'receipt_donor',
      hasFile: false,
    });
    expect(res).toEqual({
      ok: true,
      data: {
        audited: true,
        channel: 'whatsapp_link',
        recipientCount: 1,
        receiptId: tA.receiptId,
      },
    });

    const rows = (
      await client.execute({
        sql: "SELECT action, entity_type, entity_id, actor_user_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'share.whatsapp'",
        args: [tA.tenantId],
      })
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entity_id).toBe(tA.receiptId);
    expect(rows[0]!.actor_user_id).toBe(tA.adminId);
    const parsedAfter = JSON.parse(String(rows[0]!.after));
    expect(parsedAfter).toEqual({
      channel: 'whatsapp_link',
      recipientCount: 1,
      receiptNo: tA.receiptNo,
      templateKey: 'receipt_donor',
      hasFile: false,
    });

    // Strict schema rejects attempts to log message text
    const rejected = await recordShareAudit(ctxA, { db, client }, {
      channel: 'whatsapp_link',
      recipientCount: 1,
      message: 'DO NOT LOG THIS MESSAGE BODY',
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.code).toBe('INVALID_INPUT');
  });

  it('enforces collector own-receipt check, cross-tenant NOT_FOUND, read-only impersonation, and suspended tenant guards', async () => {
    const collectorCtx = makeCtx(tA, tA.collectorId, 'collector');
    // Receipt was created by adminId, so collector cannot audit sharing another staff member's receipt
    await expect(
      recordShareAudit(collectorCtx, { db, client }, { channel: 'whatsapp_link', receiptId: tA.receiptId, recipientCount: 1 }),
    ).rejects.toThrow(AuthzError);

    // Cross-tenant receipt ID -> NOT_FOUND
    const ctxB = makeCtx(tB, tB.adminId, 'inst_admin');
    await expect(
      recordShareAudit(ctxB, { db, client }, { channel: 'whatsapp_link', receiptId: tA.receiptId, recipientCount: 1 }),
    ).rejects.toThrow(LedgerError);

    // Read-only impersonation / non-writable -> READ_ONLY
    const readOnlyCtx = makeCtx(tA, tA.adminId, 'inst_admin', { writable: false });
    await expect(
      recordShareAudit(readOnlyCtx, { db, client }, { channel: 'whatsapp_link', recipientCount: 1 }),
    ).rejects.toMatchObject({ code: 'READ_ONLY' });

    // Suspended tenant -> TENANT_SUSPENDED
    const suspendedCtx = makeCtx(tA, tA.adminId, 'inst_admin', { status: 'suspended' });
    await expect(
      recordShareAudit(suspendedCtx, { db, client }, { channel: 'whatsapp_link', recipientCount: 1 }),
    ).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
  });
});
