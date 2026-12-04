/**
 * Receipt verification & PDF size tests (P4-S03):
 * - Public lookup projects ONLY non-sensitive display fields (zero internal ULIDs or donor/collector PII)
 * - Forged/unknown share tokens return null
 * - Voided receipts set `isVoided: true`
 * - Staff lookup (`getTenantReceiptById`) enforces tenancy & collector own-only RBAC
 * - Generated PDF with real NotoSansBengali TTF + QR code is valid `%PDF-` and `< 60 KB`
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
import { buildReceiptDocDefinition } from '@/lib/pdf/receipt-pdf';
import { buildQrSvgPath } from '@/lib/qr';
import { postEntry } from './post';
import { getPublicReceiptByToken, getTenantReceiptById, rotateReceiptShareToken } from './receipts';
import { reverseEntry } from './reverse';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let adminA: Ctx;
let collectorA: Ctx;
let adminB: Ctx;

const NOW = new Date('2026-11-26T20:00:00Z');
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

let receiptIdA = '';
let shareTokenA = '';
let receiptIdColA = '';
let entryIdA = '';
const donorMobileSecret = '+8801999888777';

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-rcpt-'));
  client = createClient({ url: `file:${path.join(dir, 'r.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  const mkUser = async (id: string, name: string, mobile: string) => {
    await exec('INSERT INTO users (id,name,mobile,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,0,1,?,?)', [
      id, name, mobile, `${id}@x.com`, ts, ts,
    ]);
    return { id, name, mobile, email: `${id}@x.com`, locale: 'bn' as const };
  };

  const uAdmA = await mkUser('ur-adm-a', 'অ্যাডমিন করিম', '+8801711000001');
  const uColA = await mkUser('ur-col-a', 'আদায়কারী রহিম', '+8801711000002');
  const uAdmB = await mkUser('ur-adm-b', 'Admin B', '+8801711000003');

  const seedOrg = async (tenId: string, slug: string, name: string, owner: CtxUser) => {
    await exec('INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
      tenId, slug, name, `${name} বাংলা`, '+8801700000000', 'Mirpur, Dhaka', 'active', owner.id, ts, ts,
    ]);
    await seedTenant(db, tenId);
  };
  await seedOrg('ten-rc-a', 'rc-a', 'Madrasa Al-Noor', uAdmA);
  await seedOrg('ten-rc-b', 'rc-b', 'Other Trust', uAdmB);

  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)', [
    'mr-a1', 'ten-rc-a', uAdmA.id, 'inst_admin', 'active', ts, ts,
    'mr-a2', 'ten-rc-a', uColA.id, 'collector', 'active', ts, ts,
    'mr-b1', 'ten-rc-b', uAdmB.id, 'inst_admin', 'active', ts, ts,
  ]);

  const funds = await rows("SELECT id FROM funds WHERE tenant_id = 'ten-rc-a' AND code = 'GF'");
  const heads = await rows("SELECT id FROM heads WHERE tenant_id = 'ten-rc-a' AND code = 'DONATION'");
  const pms = await rows("SELECT id FROM payment_methods WHERE tenant_id = 'ten-rc-a' AND type = 'cash'");
  const gfId = String(funds[0]!.id);
  const donHeadId = String(heads[0]!.id);
  const cashId = String(pms[0]!.id);

  await exec('INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)', ['ten-rc-a', 'mr-a2', donHeadId]);

  await exec(
    'INSERT INTO donors (id,tenant_id,donor_code,name,mobile,address,notes,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,1,?,?,?)',
    ['don-secret-1', 'ten-rc-a', 'D7K3M9QX', 'হাজী জালাল উদ্দিন', donorMobileSecret, 'Secret Home Street 42', 'Private note', uAdmA.id, ts, ts],
  );

  adminA = (await resolveCtx(db, uAdmA, 'rc-a'))!;
  collectorA = (await resolveCtx(db, uColA, 'rc-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'rc-b'))!;

  const resA = await postEntry(
    adminA,
    { db, client },
    {
      type: 'income',
      fundId: gfId,
      headId: donHeadId,
      paymentMethodId: cashId,
      amount: 125_050,
      donorId: 'don-secret-1',
      memo: 'Internal admin memo NOT for public',
      idempotencyKey: 'rc-post-1-123456',
    },
    { now: NOW },
  );
  if (!resA.ok || !resA.data.receipt) throw new Error('post A failed');
  receiptIdA = resA.data.receipt.id;
  shareTokenA = resA.data.receipt.shareToken;
  entryIdA = resA.data.entry.id;

  const resCol = await postEntry(
    collectorA,
    { db, client },
    {
      type: 'income',
      fundId: gfId,
      headId: donHeadId,
      paymentMethodId: cashId,
      amount: 50_000,
      payerName: 'Walk-in Donor',
      idempotencyKey: 'rc-post-2-123456',
    },
    { now: NOW },
  );
  if (!resCol.ok || !resCol.data.receipt) throw new Error('post Col failed');
  receiptIdColA = resCol.data.receipt.id;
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

describe('Public & Tenant receipt queries', () => {
  it('projects strictly minimal public DTO (zero internal ULIDs, donor phone/address, or staff memo)', async () => {
    const pub = await getPublicReceiptByToken(db, shareTokenA);
    expect(pub).not.toBeNull();
    expect(pub).toMatchObject({
      receiptNo: expect.stringMatching(/-2026-000001$/),
      amount: 125_050,
      donorName: 'হাজী জালাল উদ্দিন',
      donorCode: 'D7K3M9QX',
      collectorName: 'অ্যাডমিন করিম',
      isVoided: false,
    });

    const json = JSON.stringify(pub);
    expect(json).not.toContain(donorMobileSecret);
    expect(json).not.toContain('Secret Home Street 42');
    expect(json).not.toContain('Private note');
    expect(json).not.toContain('Internal admin memo');
    expect(json).not.toContain('ten-rc-a');
    expect(json).not.toContain(receiptIdA);
    expect(json).not.toContain(entryIdA);
    expect(json).not.toContain('don-secret-1');
    expect(json).not.toContain('ur-adm-a');

    // Forged / malformed / unknown token -> null
    expect(await getPublicReceiptByToken(db, 'short')).toBeNull();
    expect(await getPublicReceiptByToken(db, 'nonexistent_token_0123456789abcdef')).toBeNull();
  });

  it('enforces tenant isolation and collector own-receipt RBAC on getTenantReceiptById', async () => {
    // Tenant B admin asking for tenant A receipt -> null (404)
    expect(await getTenantReceiptById(adminB, { db, client }, receiptIdA, NOW)).toBeNull();
    // Collector A asking for Admin A receipt -> FORBIDDEN
    await expect(getTenantReceiptById(collectorA, { db, client }, receiptIdA, NOW)).rejects.toThrow(/FORBIDDEN/);
    // Collector A asking for own receipt -> allowed
    const own = await getTenantReceiptById(collectorA, { db, client }, receiptIdColA, NOW);
    expect(own?.receiptId).toBe(receiptIdColA);
    // Admin A sees memo too
    const adm = await getTenantReceiptById(adminA, { db, client }, receiptIdA, NOW);
    expect(adm?.memo).toBe('Internal admin memo NOT for public');
  });

  it('marks public & staff receipts isVoided=true once reversed', async () => {
    const rev = await reverseEntry(
      adminA,
      { db, client },
      { entryId: entryIdA, reason: 'Wrong amount entered', idempotencyKey: 'rc-rev-1-123456' },
      { now: NOW },
    );
    expect(rev.ok).toBe(true);

    const pubVoided = await getPublicReceiptByToken(db, shareTokenA);
    expect(pubVoided?.isVoided).toBe(true);
    const staffVoided = await getTenantReceiptById(adminA, { db, client }, receiptIdA, NOW);
    expect(staffVoided?.isVoided).toBe(true);
    expect(staffVoided?.canReverse).toBe(false);
  });

  it('rotates public share_token for inst_admin only, preserves receipt & void status, and audits without tokens (CR08)', async () => {
    const readOnlyCtx: Ctx = Object.freeze({ ...adminA, writable: false });
    await expect(rotateReceiptShareToken(collectorA, { db, client }, { receiptId: receiptIdColA })).rejects.toThrow(/FORBIDDEN/);
    await expect(rotateReceiptShareToken(readOnlyCtx, { db, client }, { receiptId: receiptIdA })).rejects.toThrow(/READ_ONLY/);
    await expect(rotateReceiptShareToken(adminB, { db, client }, { receiptId: receiptIdA })).rejects.toThrow(/NOT_FOUND/);

    const rotated = await rotateReceiptShareToken(adminA, { db, client }, { receiptId: receiptIdA });
    expect(rotated.receiptId).toBe(receiptIdA);
    expect(rotated.shareToken).toMatch(/^[A-Za-z0-9_-]{24,}$/);
    expect(rotated.shareToken).not.toBe(shareTokenA);

    // Old link returns null (404), new link preserves immutable receipt identity & void state
    expect(await getPublicReceiptByToken(db, shareTokenA)).toBeNull();
    const pubNew = await getPublicReceiptByToken(db, rotated.shareToken);
    expect(pubNew).toMatchObject({
      shareToken: rotated.shareToken,
      receiptNo: rotated.receiptNo,
      isVoided: true,
    });

    const audits = await rows("SELECT action, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'receipt.share_token_rotated'", [
      adminA.tenant.id,
      receiptIdA,
    ]);
    expect(audits).toHaveLength(1);
    expect(String(audits[0]!.after)).not.toContain(shareTokenA);
    expect(String(audits[0]!.after)).not.toContain(rotated.shareToken);

    shareTokenA = rotated.shareToken;
  });
});

describe('QR SVG & Bangla PDF budget (< 60 KB)', () => {
  it('generates valid SVG path QR and compact < 60 KB PDF with embedded NotoSansBengali TTF', async () => {
    const qr = buildQrSvgPath('https://arqamiq.example/bn/receipt/abc123');
    expect(qr.size).toBeGreaterThanOrEqual(21);
    expect(qr.path.startsWith('M')).toBe(true);

    const pub = (await getPublicReceiptByToken(db, shareTokenA))!;
    const pdfmake = (await import('pdfmake')).default;
    const fontPath = path.resolve(process.cwd(), 'public/fonts/NotoSansBengali-Regular.ttf');
    pdfmake.setFonts({
      Helvetica: { normal: 'Helvetica' },
      NotoSansBengali: { normal: fontPath, bold: fontPath, italics: fontPath, bolditalics: fontPath },
    });

    const def = buildReceiptDocDefinition(pub, 'bn', 'https://arqamiq.example/bn/receipt/token123', {
      receiptTitle: 'রসিদ / RECEIPT',
      voidWatermark: 'বাতিল / VOID',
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
      verifyScanLabel: 'যাচাই করতে QR স্ক্যান করুন',
    });

    const buf = await pdfmake.createPdf(def).getBuffer();
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(buf.length).toBeLessThan(60 * 1024); // strictly < 60 KB (AGENT_SKILLS §3)
    expect(buf.includes(Buffer.from('/BaseFont /Helvetica'))).toBe(true);
  });
});
