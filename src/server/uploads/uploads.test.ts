/**
 * Uploads integration suite: R2 SigV4 presigner, object key rules, presign authorisation,
 * attachment DB persistence (tenant prefix, entity ownership, >500 KB DB CHECK, audit),
 * signed GET URL isolation, and POST /api/upload/presign route security.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { postEntry } from '@/server/ledger/post';
import { buildR2ObjectKey, readR2Env, signR2Url } from './r2';
import { createUploadPresign, getSignedAttachmentUrl, saveAttachment } from './service';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

const NOW = new Date('2026-11-24T20:00:00Z'); // 2026-11-25 02:00 Asia/Dhaka
const R2_ENV = {
  R2_ACCOUNT_ID: 'acc12345',
  R2_ACCESS_KEY_ID: 'AKIAEXAMPLEKEY',
  R2_SECRET_ACCESS_KEY: 'super-secret-r2-access-key-0123456789',
  R2_BUCKET: 'arqamiq-uploads',
};

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

interface TenantFixture {
  tenantId: string;
  slug: string;
  gfId: string;
  cashId: string;
  donHeadId: string;
  adminUser: CtxUser;
  collectorUser: CtxUser;
  adminCtx: Ctx;
  collectorCtx: Ctx;
  suspendedCtx: Ctx;
}

let tA: TenantFixture;
let tB: TenantFixture;

async function mkUser(id: string): Promise<CtxUser> {
  const ts = Date.now();
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [id, `User ${id}`, `${id}@x.com`, ts, ts],
  );
  return { id, name: `User ${id}`, mobile: null, email: `${id}@x.com`, locale: 'bn' };
}

async function setupTenant(tag: string): Promise<TenantFixture> {
  const ts = Date.now();
  const tenantId = `ten-up-${tag}`;
  const slug = `up-${tag}`;
  const adminUser = await mkUser(`uu-${tag}-admin`);
  const collectorUser = await mkUser(`uu-${tag}-coll`);

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Inst ${tag}`, '+8801700000000', 'Dhaka', 'active', adminUser.id, ts, ts],
  );
  await seedTenant(db, tenantId);
  const mColl = `mu-${tag}-coll`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [`mu-${tag}-adm`, tenantId, adminUser.id, 'inst_admin', 'active', ts, ts, mColl, tenantId, collectorUser.id, 'collector', 'active', ts, ts],
  );
  const funds = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const heads = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const donHeadId = String(heads.find((h) => h.code === 'DONATION')!.id);
  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [tenantId, mColl, donHeadId]);

  const adminCtx = (await resolveCtx(db, adminUser, slug))!;
  const collectorCtx = (await resolveCtx(db, collectorUser, slug))!;
  const suspendedCtx: Ctx = Object.freeze({
    ...adminCtx,
    tenant: Object.freeze({ ...adminCtx.tenant, status: 'suspended' as const }),
    writable: false,
  });

  return {
    tenantId,
    slug,
    gfId: String(funds.find((f) => f.code === 'GF')!.id),
    cashId: String(cash!.id),
    donHeadId,
    adminUser,
    collectorUser,
    adminCtx,
    collectorCtx,
    suspendedCtx,
  };
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-uploads-'));
  client = createClient({ url: `file:${path.join(dir, 'u.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a');
  tB = await setupTenant('b');
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* temp dir */
  }
});

describe('R2 configuration, object keys & SigV4 presigner', () => {
  it('fails closed on missing or invalid R2 env vars', () => {
    expect(() => readR2Env({})).toThrow(/R2_ACCOUNT_ID/);
    expect(() => readR2Env({ ...R2_ENV, R2_ACCOUNT_ID: 'bad.host/x' })).toThrow(/R2_ACCOUNT_ID/);
    expect(() => readR2Env({ ...R2_ENV, R2_BUCKET: 'Bad_Bucket!' })).toThrow(/R2_BUCKET/);
    expect(readR2Env(R2_ENV)).toMatchObject({
      accountId: 'acc12345',
      bucket: 'arqamiq-uploads',
      endpoint: 'https://acc12345.r2.cloudflarestorage.com',
    });
  });

  it('builds tenant-prefixed object keys using Asia/Dhaka year/month', () => {
    const k = buildR2ObjectKey('ten-up-a', 'image/webp', NOW);
    expect(k).toMatch(/^ten-up-a\/2026\/11\/[0-9A-HJKMNP-TV-Z]{26}\.webp$/);
    const kPdf = buildR2ObjectKey('ten-up-a', 'application/pdf', NOW);
    expect(kPdf.endsWith('.pdf')).toBe(true);
  });

  it('signs deterministic SigV4 PUT (<=300s) and GET (<=3600s) URLs and caps expiry', () => {
    const cfg = readR2Env(R2_ENV);
    const put = signR2Url(cfg, {
      method: 'PUT',
      key: 'ten-up-a/2026/11/01JB123456789ABCDEFGHJKMNP.webp',
      contentType: 'image/webp',
      expiresInSec: 300,
      now: NOW,
    });
    const u = new URL(put);
    expect(u.origin).toBe('https://acc12345.r2.cloudflarestorage.com');
    expect(u.pathname).toBe('/arqamiq-uploads/ten-up-a/2026/11/01JB123456789ABCDEFGHJKMNP.webp');
    expect(u.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(u.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(u.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
    expect(u.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);

    // Expiry bounds enforced
    expect(() =>
      signR2Url(cfg, { method: 'PUT', key: 'ten-up-a/2026/11/a.webp', contentType: 'image/webp', expiresInSec: 301, now: NOW }),
    ).toThrow(/expires/i);
    expect(() =>
      signR2Url(cfg, { method: 'GET', key: 'ten-up-a/2026/11/a.webp', expiresInSec: 3601, now: NOW }),
    ).toThrow(/expires/i);

    const putWithLen = signR2Url(cfg, {
      method: 'PUT',
      key: 'ten-up-a/2026/11/01JB123456789ABCDEFGHJKMNP.webp',
      contentType: 'image/webp',
      contentLength: 81_920,
      expiresInSec: 300,
      now: NOW,
    });
    expect(new URL(putWithLen).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(() =>
      signR2Url(cfg, {
        method: 'PUT',
        key: 'ten-up-a/2026/11/a.webp',
        contentType: 'image/webp',
        contentLength: 0,
        expiresInSec: 300,
        now: NOW,
      }),
    ).toThrow(/contentLength/i);

    const getUrl = new URL(signR2Url(cfg, { method: 'GET', key: 'ten-up-a/2026/11/a.webp', expiresInSec: 3600, now: NOW }));
    expect(getUrl.searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(getUrl.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });
});

describe('createUploadPresign(), saveAttachment() & getSignedAttachmentUrl()', () => {
  it('presign allows writable staff, validates mime & 500 KB max, refuses read-only/suspended', async () => {
    const ok = await createUploadPresign(tA.collectorCtx, R2_ENV, { mime: 'image/webp', sizeBytes: 90_000 }, NOW);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.r2Key.startsWith(`${tA.tenantId}/2026/11/`)).toBe(true);
      expect(ok.data.expiresInSec).toBe(300);
      expect(ok.data.headers).toEqual({ 'Content-Type': 'image/webp' });
    }

    expect(await createUploadPresign(tA.adminCtx, R2_ENV, { mime: 'image/svg+xml', sizeBytes: 1000 }, NOW)).toMatchObject({
      ok: false,
      code: 'INVALID_INPUT',
    });
    expect(await createUploadPresign(tA.adminCtx, R2_ENV, { mime: 'image/webp', sizeBytes: 512_001 }, NOW)).toMatchObject({
      ok: false,
      code: 'INVALID_INPUT',
    });
    expect(await createUploadPresign(tA.suspendedCtx, R2_ENV, { mime: 'image/webp', sizeBytes: 1000 }, NOW)).toEqual({
      ok: false,
      code: 'TENANT_SUSPENDED',
    });
    const roCtx: Ctx = Object.freeze({ ...tA.adminCtx, writable: false });
    expect(await createUploadPresign(roCtx, R2_ENV, { mime: 'image/webp', sizeBytes: 1000 }, NOW)).toEqual({
      ok: false,
      code: 'READ_ONLY',
    });
  });

  it('saveAttachment enforces tenant prefix, entity tenancy, role, >500 KB DB CHECK, and atomic audit', async () => {
    const postedA = await postEntry(
      tA.collectorCtx,
      { db, client },
      { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 10_000, idempotencyKey: `up-${++seq}-12345678` },
      { now: NOW },
    );
    const postedB = await postEntry(
      tB.adminCtx,
      { db, client },
      { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 10_000, idempotencyKey: `up-${++seq}-12345678` },
      { now: NOW },
    );
    if (!postedA.ok || !postedB.ok) throw new Error('post failed');

    // Key from another tenant -> INVALID_ATTACHMENT
    expect(
      await saveAttachment(tA.adminCtx, { db, client }, {
        entityType: 'journal_entry',
        entityId: postedA.data.entry.id,
        r2Key: `${tB.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`,
        mime: 'image/webp',
        sizeBytes: 40_000,
      }),
    ).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });

    // MIME vs extension mismatch -> INVALID_ATTACHMENT
    expect(
      await saveAttachment(tA.adminCtx, { db, client }, {
        entityType: 'journal_entry',
        entityId: postedA.data.entry.id,
        r2Key: `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.pdf`,
        mime: 'image/webp',
        sizeBytes: 40_000,
      }),
    ).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });

    // Path traversal key -> INVALID_ATTACHMENT
    expect(
      await saveAttachment(tA.adminCtx, { db, client }, {
        entityType: 'journal_entry',
        entityId: postedA.data.entry.id,
        r2Key: `${tA.tenantId}/../${tB.tenantId}/a.webp`,
        mime: 'image/webp',
        sizeBytes: 40_000,
      }),
    ).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });

    // Entity belonging to tenant B -> NOT_FOUND
    expect(
      await saveAttachment(tA.adminCtx, { db, client }, {
        entityType: 'journal_entry',
        entityId: postedB.data.entry.id,
        r2Key: `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`,
        mime: 'image/webp',
        sizeBytes: 40_000,
      }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Collector cannot attach tenant logo (inst_admin only) -> FORBIDDEN
    expect(
      await saveAttachment(tA.collectorCtx, { db, client }, {
        entityType: 'tenant',
        entityId: tA.tenantId,
        r2Key: `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`,
        mime: 'image/webp',
        sizeBytes: 25_000,
      }),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // > 500 KB rejected both by zod and DB CHECK att_size_ck
    expect(
      await saveAttachment(tA.adminCtx, { db, client }, {
        entityType: 'tenant',
        entityId: tA.tenantId,
        r2Key: `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`,
        mime: 'image/webp',
        sizeBytes: 512_001,
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    await expect(
      exec(
        "INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES ('att-big',?,?,?,?,?,?,?,?)",
        [tA.tenantId, 'tenant', tA.tenantId, `${tA.tenantId}/2026/11/big.webp`, 'image/webp', 512_001, tA.adminUser.id, Date.now()],
      ),
    ).rejects.toThrow(/att_size_ck/);

    // Valid save -> persists row + audit log atomically
    const validKey = `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`;
    const saved = await saveAttachment(tA.adminCtx, { db, client }, {
      entityType: 'tenant',
      entityId: tA.tenantId,
      r2Key: validKey,
      mime: 'image/webp',
      sizeBytes: 42_000,
      width: 512,
      height: 512,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.data.r2Key).toBe(validKey);
    const audits = await rows("SELECT action, entity_id FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'attachment.create'", [
      tA.tenantId,
      saved.data.id,
    ]);
    expect(audits).toHaveLength(1);

    // Replay / duplicate r2Key -> INVALID_ATTACHMENT
    expect(
      await saveAttachment(tA.adminCtx, { db, client }, {
        entityType: 'tenant',
        entityId: tA.tenantId,
        r2Key: validKey,
        mime: 'image/webp',
        sizeBytes: 42_000,
      }),
    ).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });

    // Signed GET URL: admin succeeds (even when suspended), collector cannot read tenant logo or other staff entry -> FORBIDDEN, tenant B gets NOT_FOUND
    const getA = await getSignedAttachmentUrl(tA.suspendedCtx, { db, client }, R2_ENV, { attachmentId: saved.data.id }, NOW);
    expect(getA.ok).toBe(true);
    if (getA.ok) {
      const u = new URL(getA.data.url);
      expect(u.pathname).toBe(`/arqamiq-uploads/${validKey}`);
      expect(Number(u.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(3600);
    }
    expect(
      await getSignedAttachmentUrl(tA.collectorCtx, { db, client }, R2_ENV, { attachmentId: saved.data.id }, NOW),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Collector CAN read signed URL for their own entry's attachment
    const collSaved = await saveAttachment(tA.collectorCtx, { db, client }, {
      entityType: 'journal_entry',
      entityId: postedA.data.entry.id,
      r2Key: `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNQ.webp`,
      mime: 'image/webp',
      sizeBytes: 18_000,
    });
    if (!collSaved.ok) throw new Error('collector save failed');
    expect(
      (await getSignedAttachmentUrl(tA.collectorCtx, { db, client }, R2_ENV, { attachmentId: collSaved.data.id }, NOW)).ok,
    ).toBe(true);

    const getB = await getSignedAttachmentUrl(tB.adminCtx, { db, client }, R2_ENV, { attachmentId: saved.data.id }, NOW);
    expect(getB).toEqual({ ok: false, code: 'NOT_FOUND' });
  });
});

describe('POST /api/upload/presign route handler', () => {
  it('returns 401 unauthenticated, 404 non-member, 403 suspended, 400 invalid input, 200 valid, 503 missing R2 env', async () => {
    let signedInUser: (CtxUser & { mustChangePassword?: boolean }) | null = null;
    vi.doMock('@/server/auth/session', () => ({ currentUser: async () => signedInUser }));
    vi.doMock('@/server/auth/auth', () => ({ getAuth: () => ({ db, client }) }));

    const { POST } = await import('@/app/api/upload/presign/route');
    const req = (body: unknown) =>
      new Request('http://localhost:3000/api/upload/presign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });

    // 401 when logged out
    expect((await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 5000 }))).status).toBe(401);

    // 404 when signed in as non-member (tenant B user requesting tenant A)
    signedInUser = tB.adminUser;
    expect((await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 5000 }))).status).toBe(404);

    // Staff must set their own password before using tenant uploads.
    signedInUser = { ...tA.adminUser, mustChangePassword: true };
    expect((await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 5000 }))).status).toBe(403);

    // 503 when R2 env missing
    signedInUser = tA.adminUser;
    const savedEnv = { ...process.env };
    delete process.env.R2_ACCOUNT_ID;
    expect((await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 5000 }))).status).toBe(503);

    // 200 when R2 env set and valid request
    Object.assign(process.env, R2_ENV);
    try {
      const okRes = await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 50_000 }));
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { ok: boolean; data: { r2Key: string; url: string } };
      expect(okBody.ok).toBe(true);
      expect(okBody.data.r2Key.startsWith(`${tA.tenantId}/`)).toBe(true);

      // 400 on > 500 KB or bad MIME or malformed JSON
      expect((await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 512_001 }))).status).toBe(400);
      expect((await POST(req({ slug: tA.slug, mime: 'text/html', sizeBytes: 100 }))).status).toBe(400);
      expect((await POST(req('{bad'))).status).toBe(400);

      // 403 when tenant is suspended
      await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tA.tenantId]);
      expect((await POST(req({ slug: tA.slug, mime: 'image/webp', sizeBytes: 5000 }))).status).toBe(403);
      await exec("UPDATE tenants SET status = 'active' WHERE id = ?", [tA.tenantId]);
    } finally {
      process.env = savedEnv;
      vi.doUnmock('@/server/auth/session');
      vi.doUnmock('@/server/auth/auth');
    }
  });
});
