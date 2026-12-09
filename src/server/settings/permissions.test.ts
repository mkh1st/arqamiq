import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { todayDhaka } from '@/lib/date';
import { NON_GRANTABLE_CAPABILITIES, can } from '@/server/auth/rbac';
import { postEntry } from '@/server/ledger/post';
import { assignBook, createBook, readRegister, returnBook } from '@/server/receipt-books/service';
import { getRolePermissionsData, resetRolePermissions, updateRolePermission } from './permissions';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
const NOW = Date.now();
const TODAY = todayDhaka(new Date());

const exec = (sqlText: string, args: unknown[] = []) => client.execute({ sql: sqlText, args: args as never });

async function mkUser(id: string): Promise<CtxUser> {
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [id, `User ${id}`, `${id}@example.com`, NOW, NOW],
  );
  return { id, name: `User ${id}`, mobile: null, email: `${id}@example.com`, locale: 'en' };
}

async function mkTenant(id: string, slug: string, creatorId: string) {
  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [id, slug, `Tenant ${slug}`, '+8801700000000', 'Dhaka', 'RP', creatorId, NOW, NOW],
  );
}

async function mkMember(tenantId: string, userId: string, role: 'inst_admin' | 'cashier' | 'collector') {
  const mId = `m-${tenantId}-${userId}`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [mId, tenantId, userId, role, 'active', NOW, NOW],
  );
  return mId;
}

async function resolve(user: CtxUser, slug: string): Promise<Ctx> {
  const ctx = await resolveCtx(db, user, slug);
  if (!ctx) throw new Error(`Failed to resolve ctx for ${user.id}@${slug}`);
  return ctx;
}

let adminA: CtxUser;
let cashierA: CtxUser;
let collectorA: CtxUser;
let adminB: CtxUser;
let cashierB: CtxUser;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-perm-'));
  client = createClient({ url: `file:${path.join(dir, 'perm.db').split(path.sep).join('/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  adminA = await mkUser('u-admin-a');
  cashierA = await mkUser('u-cashier-a');
  collectorA = await mkUser('u-collector-a');
  adminB = await mkUser('u-admin-b');
  cashierB = await mkUser('u-cashier-b');

  await mkTenant('t-a', 'org-a', adminA.id);
  await mkTenant('t-b', 'org-b', adminB.id);

  await mkMember('t-a', adminA.id, 'inst_admin');
  await mkMember('t-a', cashierA.id, 'cashier');
  const colMemA = await mkMember('t-a', collectorA.id, 'collector');
  await mkMember('t-b', adminB.id, 'inst_admin');
  await mkMember('t-b', cashierB.id, 'cashier');

  // Seed fund, heads, payment method, and collector scope for Tenant A
  await exec('INSERT INTO funds (id,tenant_id,code,name,is_default,is_restricted,created_at,updated_at) VALUES (?,?,?,?,1,0,?,?)',
    ['fund-a', 't-a', 'GF', 'General Fund', NOW, NOW]);
  await exec('INSERT INTO heads (id,tenant_id,kind,code,name,scope,is_system,is_active,created_at,updated_at) VALUES (?,?,?,?,?,0,1,?,?)'.replace(',0,1,', ",'global',0,1,"),
    ['head-inc-a', 't-a', 'income', 'DON', 'Donation', NOW, NOW]);
  await exec('INSERT INTO heads (id,tenant_id,kind,code,name,scope,is_system,is_active,created_at,updated_at) VALUES (?,?,?,?,?,0,1,?,?)'.replace(',0,1,', ",'global',0,1,"),
    ['head-other-a', 't-a', 'income', 'FEE', 'Fees', NOW, NOW]);
  await exec('INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)',
    ['t-a', colMemA, 'head-inc-a']);
  await exec('INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,?,?,1,?)',
    ['pm-cash-a', 't-a', 'cash', 'Cash', NOW]);
}, 60_000);

afterAll(() => {
  client.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows retains SQLite lock briefly. */
  }
});

describe('Admin-editable role permissions (P13-S16)', () => {
  it('grants receipt_book.manage to cashier -> cashier can create, assign, read all, and return; revoking blocks again', async () => {
    const adminCtx = await resolve(adminA, 'org-a');
    const deps = { db, client };

    // Before grant: cashier cannot create/assign/return or view all
    const beforeCashier = await resolve(cashierA, 'org-a');
    await expect(createBook(beforeCashier, deps, { bookNumber: 'B-01', pageFrom: 1, pageTo: 20 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const regBefore = await readRegister(beforeCashier, deps);
    expect(regBefore.viewAll).toBe(false);

    // Grant receipt_book.manage to cashier
    const grantRes = await updateRolePermission(adminCtx, deps, {
      role: 'cashier',
      capability: 'receipt_book.manage',
      allowed: true,
    });
    expect(grantRes.ok).toBe(true);
    if (grantRes.ok) {
      expect(grantRes.data.hasOverrides).toBe(true);
    }

    // Tenant B cashier is completely unaffected
    const otherCashier = await resolve(cashierB, 'org-b');
    expect(can(otherCashier, 'receipt_book.manage')).toBe(false);
    expect(can(otherCashier, 'receipt_book.view_all')).toBe(false);

    // Tenant A cashier can now create, assign, read all, and return
    const grantedCashier = await resolve(cashierA, 'org-a');
    expect(can(grantedCashier, 'receipt_book.manage')).toBe(true);
    expect(can(grantedCashier, 'receipt_book.view_all')).toBe(true);

    expect(await createBook(grantedCashier, deps, { bookNumber: 'B-01', pageFrom: 1, pageTo: 20 })).toBe('created');
    const regAfterGrant = await readRegister(grantedCashier, deps);
    expect(regAfterGrant.viewAll).toBe(true);
    expect(regAfterGrant.books).toHaveLength(1);

    const bookId = regAfterGrant.books[0]!.id;
    const targetMember = regAfterGrant.members.find((m) => m.userId === collectorA.id)!;
    expect(await assignBook(grantedCashier, deps, { bookId, membershipId: targetMember.membershipId })).toBe('assigned');

    const regAssigned = await readRegister(grantedCashier, deps);
    const activeAssign = regAssigned.books[0]!.assignments[0]!;
    expect(
      await returnBook(grantedCashier, deps, {
        assignmentId: activeAssign.id,
        lastUsedPage: null,
        unused: true,
        verification: activeAssign.verification!,
      }),
    ).toBe('returned');

    // Audit row recorded
    const audits = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, 'role_permission.update'));
    expect(audits.length).toBeGreaterThanOrEqual(1);

    // Revoke receipt_book.manage -> server refuses again
    const revokeRes = await updateRolePermission(adminCtx, deps, {
      role: 'cashier',
      capability: 'receipt_book.manage',
      allowed: false,
    });
    expect(revokeRes.ok).toBe(true);

    const revokedCashier = await resolve(cashierA, 'org-a');
    await expect(createBook(revokedCashier, deps, { bookNumber: 'B-02', pageFrom: 21, pageTo: 40 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const regRevoked = await readRegister(revokedCashier, deps);
    expect(regRevoked.viewAll).toBe(false);
  });

  it('refuses locked capabilities, unknown capabilities, non-admin callers, and read-only mode with zero writes', async () => {
    const adminCtx = await resolve(adminA, 'org-a');
    const deps = { db, client };
    const beforeCount = (await db.select().from(schema.rolePermissions)).length;

    for (const lockedCap of NON_GRANTABLE_CAPABILITIES) {
      const res = await updateRolePermission(adminCtx, deps, {
        role: 'cashier',
        capability: lockedCap,
        allowed: true,
        unconditional: true,
      });
      expect(res).toEqual({ ok: false, code: 'FORBIDDEN' });
    }

    const unknownRes = await updateRolePermission(adminCtx, deps, {
      role: 'cashier',
      capability: 'unknown.cap',
      allowed: true,
    });
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) expect(unknownRes.code).toBe('INVALID_INPUT');

    const cashierCtx = await resolve(cashierA, 'org-a');
    await expect(getRolePermissionsData(cashierCtx, deps)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const cashierWrite = await updateRolePermission(cashierCtx, deps, {
      role: 'collector',
      capability: 'entry.expense',
      allowed: true,
    });
    expect(cashierWrite).toEqual({ ok: false, code: 'FORBIDDEN' });

    const readOnlyAdmin = Object.freeze({ ...adminCtx, writable: false });
    const roRes = await updateRolePermission(readOnlyAdmin, deps, {
      role: 'cashier',
      capability: 'receipt_book.manage',
      allowed: true,
    });
    expect(roRes).toEqual({ ok: false, code: 'READ_ONLY' });

    const afterCount = (await db.select().from(schema.rolePermissions)).length;
    expect(afterCount).toBe(beforeCount);
  });

  it('keeps collector head-scope on entry.income unless unconditional=true, and resets via updates without hard delete', async () => {
    const adminCtx = await resolve(adminA, 'org-a');
    const deps = { db, client };

    // Collector default: assigned head allowed today, unassigned head refused
    const defaultCol = await resolve(collectorA, 'org-a');
    const deniedUnassigned = await postEntry(defaultCol, deps, {
      type: 'income',
      fundId: 'fund-a',
      headId: 'head-other-a',
      paymentMethodId: 'pm-cash-a',
      amount: 1000,
      entryDate: TODAY,
      idempotencyKey: 'perm-col-denied-1',
      attachments: [],
    });
    expect(deniedUnassigned).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    // Explicit conditional grant still preserves assignedHeadToday
    await updateRolePermission(adminCtx, deps, {
      role: 'collector',
      capability: 'entry.income',
      allowed: true,
      unconditional: false,
    });
    const stillCondCol = await resolve(collectorA, 'org-a');
    const stillDenied = await postEntry(stillCondCol, deps, {
      type: 'income',
      fundId: 'fund-a',
      headId: 'head-other-a',
      paymentMethodId: 'pm-cash-a',
      amount: 1000,
      entryDate: TODAY,
      idempotencyKey: 'perm-col-denied-2',
      attachments: [],
    });
    expect(stillDenied).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    // Unconditional grant lifts head scope restriction
    await updateRolePermission(adminCtx, deps, {
      role: 'collector',
      capability: 'entry.income',
      allowed: true,
      unconditional: true,
    });
    const uncondCol = await resolve(collectorA, 'org-a');
    const okUncond = await postEntry(uncondCol, deps, {
      type: 'income',
      fundId: 'fund-a',
      headId: 'head-other-a',
      paymentMethodId: 'pm-cash-a',
      amount: 1000,
      entryDate: TODAY,
      idempotencyKey: 'perm-col-ok-1',
      attachments: [],
    });
    expect(okUncond.ok).toBe(true);

    const rowCountBeforeReset = (await db.select().from(schema.rolePermissions)).length;
    const resetRes = await resetRolePermissions(adminCtx, deps);
    expect(resetRes.ok).toBe(true);
    if (resetRes.ok) {
      expect(resetRes.data.hasOverrides).toBe(false);
    }
    // Reset updates rows instead of hard-deleting them
    const rowCountAfterReset = (await db.select().from(schema.rolePermissions)).length;
    expect(rowCountAfterReset).toBe(rowCountBeforeReset);

    const resetCol = await resolve(collectorA, 'org-a');
    const deniedAgain = await postEntry(resetCol, deps, {
      type: 'income',
      fundId: 'fund-a',
      headId: 'head-other-a',
      paymentMethodId: 'pm-cash-a',
      amount: 1000,
      entryDate: TODAY,
      idempotencyKey: 'perm-col-denied-3',
      attachments: [],
    });
    expect(deniedAgain).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  });

  it('fails closed when role_permissions query fails for non-admin membership', async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'aq-perm-fail-'));
    const tempClient = createClient({ url: `file:${path.join(tempDir, 'fail.db').split(path.sep).join('/')}` });
    const tempDb = drizzle(tempClient, { schema });
    try {
      await migrateDb(tempClient);
      await tempClient.execute({
        sql: 'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
        args: ['u-fc', 'Cashier FC', 'fc@example.com', NOW, NOW],
      });
      await tempClient.execute({
        sql: 'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        args: ['t-fc', 'fc-org', 'FC Org', '+8801700000001', 'Dhaka', 'FC', 'u-fc', NOW, NOW],
      });
      await tempClient.execute({
        sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        args: ['m-fc', 't-fc', 'u-fc', 'cashier', 'active', NOW, NOW],
      });
      await tempClient.executeMultiple('DROP TABLE role_permissions;');

      await expect(
        resolveCtx(tempDb, { id: 'u-fc', name: 'Cashier FC', mobile: null, email: 'fc@example.com', locale: 'en' }, 'fc-org'),
      ).rejects.toThrow();
    } finally {
      tempClient.close();
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup race */
      }
    }
  });
});
