/** RBAC: every cell of the CONTEXT §5 matrix (3 tenant roles x every capability), conditions, fail-closed paths. */
import { describe, expect, it } from 'vitest';
import type { Ctx, Role, RolePermissionOverrides } from '@/db/repo';
import { CAPABILITY_ORDER } from '@/server/settings/permissions';
import { ALL_MODULES_ENABLED } from '@/server/tenants/presets';
import {
  AuthzError,
  MATRIX,
  NON_GRANTABLE_CAPABILITIES,
  assertWritable,
  can,
  requireCan,
  requireRole,
  type Capability,
  type Entity,
} from './rbac';

const ROLES: Role[] = ['inst_admin', 'cashier', 'collector'];
const ME = 'u-me';

function ctxOf(
  role: Role,
  o: { writable?: boolean; status?: 'active' | 'suspended'; userId?: string; rolePermissions?: RolePermissionOverrides } = {},
): Ctx {
  const user = { id: o.userId ?? ME, name: 'Me', mobile: null, email: null, locale: 'bn' as const };
  return Object.freeze({
    user,
    actor: user,
    tenant: {
      id: 't1',
      slug: 's',
      name: 'T',
      nameBn: null,
      type: 'madrasah' as const,
      status: o.status ?? 'active',
      receiptPrefix: 'R',
      defaultLocale: 'bn' as const,
      modules: ALL_MODULES_ENABLED,
    },
    membership: { id: 'm1', role, status: 'active' as const },
    role,
    ...(o.rolePermissions ? { rolePermissions: o.rolePermissions } : {}),
    impersonation: null,
    writable: o.writable ?? true,
  });
}

// 2026-03-10 12:00 in Dhaka (= 06:00 UTC).
const NOW = new Date('2026-03-10T06:00:00Z');
const TODAY = '2026-03-10';
const good: Entity = { headId: 'h1', assignedHeadIds: ['h1'], entryDate: TODAY, postedAt: NOW, createdBy: ME };

// Expected result for a fully valid entity, straight from the CONTEXT §5 table.
const EXPECTED: Record<Capability, Record<Role, boolean>> = {
  'fund.manage': { inst_admin: true, cashier: false, collector: false },
  'user.manage': { inst_admin: true, cashier: false, collector: false },
  'transfer.manage': { inst_admin: true, cashier: false, collector: false },
  'period.manage': { inst_admin: true, cashier: false, collector: false },
  'entry.income': { inst_admin: true, cashier: true, collector: true },
  'entry.expense': { inst_admin: true, cashier: true, collector: false },
  'goods.receive': { inst_admin: true, cashier: true, collector: true },
  'goods.dispose': { inst_admin: true, cashier: true, collector: false },
  'goods.writeoff': { inst_admin: true, cashier: false, collector: false },
  'donor.manage': { inst_admin: true, cashier: true, collector: false },
  'donor.quickadd': { inst_admin: true, cashier: true, collector: true },
  'donor.pin.reset': { inst_admin: true, cashier: true, collector: false },
  'entry.reverse': { inst_admin: true, cashier: true, collector: false },
  'report.all': { inst_admin: true, cashier: true, collector: false },
  'report.own': { inst_admin: true, cashier: true, collector: true },
  'receipt.share': { inst_admin: true, cashier: true, collector: true },
  'receipt_book.manage': { inst_admin: true, cashier: false, collector: false },
  'receipt_book.view_all': { inst_admin: true, cashier: false, collector: false },
  'receipt.rotate_link': { inst_admin: true, cashier: false, collector: false },
  'feedback.submit': { inst_admin: true, cashier: true, collector: false },
};

describe('matrix', () => {
  it('the expectation table covers exactly the capabilities in MATRIX (no cell forgotten)', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(MATRIX).sort());
  });

  const cells = (Object.keys(EXPECTED) as Capability[]).flatMap((cap) => ROLES.map((role) => [cap, role, EXPECTED[cap][role]] as const));
  it.each(cells)('%s as %s -> %s', (cap, role, allowed) => {
    expect(can(ctxOf(role), cap, good, NOW)).toBe(allowed);
    if (allowed) expect(() => requireCan(ctxOf(role), cap, good, NOW)).not.toThrow();
    else expect(() => requireCan(ctxOf(role), cap, good, NOW)).toThrow(AuthzError);
  });

  it('a role that is not in a row never gets in, even with a perfect entity', () => {
    for (const cap of Object.keys(MATRIX) as Capability[]) {
      for (const role of ROLES) {
        if (!(role in MATRIX[cap])) expect(can(ctxOf(role), cap, good, NOW)).toBe(false);
      }
    }
  });
});

describe('fail closed', () => {
  it.each(['', 'entry.reveres', 'ENTRY.REVERSE', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'entry.income '])(
    'unknown capability %j is denied for everyone',
    (cap) => {
      for (const role of ROLES) {
        expect(can(ctxOf(role), cap, good, NOW)).toBe(false);
        expect(() => requireCan(ctxOf(role), cap, good, NOW)).toThrow(AuthzError);
      }
    },
  );

  it('an unknown role is denied everything, including requireRole', () => {
    const odd = ctxOf('inst_admin');
    const bad = Object.freeze({ ...odd, role: 'god' as unknown as Role });
    for (const cap of Object.keys(MATRIX)) expect(can(bad, cap, good, NOW)).toBe(false);
    expect(() => requireRole(bad, 'collector')).toThrow(AuthzError);
    const proto = Object.freeze({ ...odd, role: 'toString' as unknown as Role });
    expect(can(proto, 'fund.manage', good, NOW)).toBe(false);
    expect(() => requireRole(proto, 'collector')).toThrow(AuthzError);
  });

  it('can() never throws, requireCan() throws AuthzError FORBIDDEN', () => {
    expect(() => can(ctxOf('cashier'), 'nope')).not.toThrow();
    expect(() => requireCan(ctxOf('cashier'), 'fund.manage')).toThrow(expect.objectContaining({ name: 'AuthzError', code: 'FORBIDDEN' }));
  });
});

describe('requireRole (hierarchy inst_admin > cashier > collector)', () => {
  const cases: [Role, Role, boolean][] = [
    ['inst_admin', 'inst_admin', true], ['inst_admin', 'cashier', true], ['inst_admin', 'collector', true],
    ['cashier', 'inst_admin', false], ['cashier', 'cashier', true], ['cashier', 'collector', true],
    ['collector', 'inst_admin', false], ['collector', 'cashier', false], ['collector', 'collector', true],
  ];
  it.each(cases)('%s required %s -> %s', (have, need, ok) => {
    if (ok) expect(() => requireRole(ctxOf(have), need)).not.toThrow();
    else expect(() => requireRole(ctxOf(have), need)).toThrow(AuthzError);
  });
});

describe('requireRole with a mistyped minimum role', () => {
  it.each(['inst_adm', 'admin', '', 'toString', 'constructor'])('%j denies everybody, admin included', (bad) => {
    for (const role of ROLES) expect(() => requireRole(ctxOf(role), bad as Role)).toThrow(AuthzError);
  });
});

describe('collector income: assigned heads, today only', () => {
  const c = ctxOf('collector');
  it('allows an assigned head today', () => expect(can(c, 'entry.income', good, NOW)).toBe(true));
  it('denies a head that is not assigned', () => expect(can(c, 'entry.income', { ...good, headId: 'h2' }, NOW)).toBe(false));
  it('denies when no scopes were loaded or no head given (caller forgot)', () => {
    expect(can(c, 'entry.income', { ...good, assignedHeadIds: undefined }, NOW)).toBe(false);
    expect(can(c, 'entry.income', { ...good, assignedHeadIds: [] }, NOW)).toBe(false);
    expect(can(c, 'entry.income', { ...good, headId: undefined }, NOW)).toBe(false);
    expect(can(c, 'entry.income', {}, NOW)).toBe(false);
  });
  it('denies a back-dated or future-dated entry, and a missing date', () => {
    expect(can(c, 'entry.income', { ...good, entryDate: '2026-03-09' }, NOW)).toBe(false);
    expect(can(c, 'entry.income', { ...good, entryDate: '2026-03-11' }, NOW)).toBe(false);
    expect(can(c, 'entry.income', { ...good, entryDate: undefined }, NOW)).toBe(false);
  });
  it('"today" is the Dhaka day: 19:00 UTC on the 10th is already the 11th in Dhaka', () => {
    const late = new Date('2026-03-10T19:00:00Z');
    expect(can(c, 'entry.income', { ...good, entryDate: '2026-03-10' }, late)).toBe(false);
    expect(can(c, 'entry.income', { ...good, entryDate: '2026-03-11' }, late)).toBe(true);
  });
  it('goods receive needs the assigned head but not today', () => {
    expect(can(c, 'goods.receive', { ...good, entryDate: '2026-01-01' }, NOW)).toBe(true);
    expect(can(c, 'goods.receive', { ...good, headId: 'h2' }, NOW)).toBe(false);
  });
  it('admin and cashier are not head-scoped', () => {
    for (const role of ['inst_admin', 'cashier'] as Role[]) expect(can(ctxOf(role), 'entry.income', { entryDate: '2020-01-01' }, NOW)).toBe(true);
  });
});

describe('reverse entry: admin any, cashier own entries on the same Dhaka day', () => {
  const cashier = ctxOf('cashier');
  it('admin reverses any old entry', () => {
    expect(can(ctxOf('inst_admin'), 'entry.reverse', { createdBy: 'someone-else', postedAt: new Date('2020-01-01T00:00:00Z') }, NOW)).toBe(true);
    expect(can(ctxOf('inst_admin'), 'entry.reverse', {}, NOW)).toBe(true);
  });
  it('cashier: own + same day yes', () => expect(can(cashier, 'entry.reverse', { createdBy: ME, postedAt: NOW }, NOW)).toBe(true));
  it('cashier: somebody else entry no', () => expect(can(cashier, 'entry.reverse', { createdBy: 'u-other', postedAt: NOW }, NOW)).toBe(false));
  it('cashier: own entry from yesterday no', () => {
    expect(can(cashier, 'entry.reverse', { createdBy: ME, postedAt: new Date('2026-03-09T06:00:00Z') }, NOW)).toBe(false);
  });
  it('cashier: missing owner or time (caller forgot) no', () => {
    expect(can(cashier, 'entry.reverse', { postedAt: NOW }, NOW)).toBe(false);
    expect(can(cashier, 'entry.reverse', { createdBy: ME }, NOW)).toBe(false);
    expect(can(cashier, 'entry.reverse', {}, NOW)).toBe(false);
  });
  it('same Dhaka day is decided in Dhaka, not UTC', () => {
    // posted 23:30 Dhaka on the 10th (17:30Z); at 23:50 Dhaka still the same day, at 00:30 Dhaka (18:30Z) it is not
    const posted = new Date('2026-03-10T17:30:00Z');
    expect(can(cashier, 'entry.reverse', { createdBy: ME, postedAt: posted }, new Date('2026-03-10T17:50:00Z'))).toBe(true);
    expect(can(cashier, 'entry.reverse', { createdBy: ME, postedAt: posted }, new Date('2026-03-10T18:30:00Z'))).toBe(false);
  });
  it('"own" follows the effective user id', () => {
    expect(can(ctxOf('cashier', { userId: 'u-x' }), 'entry.reverse', { createdBy: ME, postedAt: NOW }, NOW)).toBe(false);
  });
});

describe('receipts: collector shares only own', () => {
  it('own yes, other no, unknown no', () => {
    const c = ctxOf('collector');
    expect(can(c, 'receipt.share', { createdBy: ME }, NOW)).toBe(true);
    expect(can(c, 'receipt.share', { createdBy: 'u-other' }, NOW)).toBe(false);
    expect(can(c, 'receipt.share', {}, NOW)).toBe(false);
  });
});

describe('assertWritable', () => {
  it('passes for a normal context', () => expect(() => assertWritable(ctxOf('inst_admin'))).not.toThrow());
  it('rejects a read-only context (read-mode impersonation) with READ_ONLY', () => {
    expect(() => assertWritable(ctxOf('inst_admin', { writable: false }))).toThrow(expect.objectContaining({ name: 'AuthzError', code: 'READ_ONLY' }));
  });
  it('rejects a suspended tenant with TENANT_SUSPENDED', () => {
    expect(() => assertWritable(ctxOf('inst_admin', { writable: false, status: 'suspended' }))).toThrow(expect.objectContaining({ code: 'TENANT_SUSPENDED' }));
  });
  it('a frozen ctx cannot be flipped to writable by a handler', () => {
    const c = ctxOf('inst_admin', { writable: false });
    expect(() => {
      (c as { writable: boolean }).writable = true;
    }).toThrow(TypeError);
    expect(() => assertWritable(c)).toThrow(AuthzError);
  });
});

describe('role permission overrides (P13-S16)', () => {
  it('CAPABILITY_ORDER covers the exact set of MATRIX capabilities', () => {
    expect([...CAPABILITY_ORDER].sort()).toEqual(Object.keys(MATRIX).sort());
  });

  it('granting receipt_book.manage to cashier also implies receipt_book.view_all', () => {
    const granted = ctxOf('cashier', {
      rolePermissions: { 'receipt_book.manage': { allowed: true, unconditional: false } },
    });
    expect(can(granted, 'receipt_book.manage', good, NOW)).toBe(true);
    expect(can(granted, 'receipt_book.view_all', good, NOW)).toBe(true);

    const revoked = ctxOf('cashier', {
      rolePermissions: { 'receipt_book.manage': { allowed: false, unconditional: false } },
    });
    expect(can(revoked, 'receipt_book.manage', good, NOW)).toBe(false);
    expect(can(revoked, 'receipt_book.view_all', good, NOW)).toBe(false);
  });

  it('granting report.all to collector also implies report.own', () => {
    const granted = ctxOf('collector', {
      rolePermissions: { 'report.all': { allowed: true, unconditional: false } },
    });
    expect(can(granted, 'report.all', good, NOW)).toBe(true);
    expect(can(granted, 'report.own', good, NOW)).toBe(true);
  });

  it('revoking a default capability (entry.expense for cashier) denies it', () => {
    const restrictedCashier = ctxOf('cashier', {
      rolePermissions: { 'entry.expense': { allowed: false, unconditional: false } },
    });
    expect(can(restrictedCashier, 'entry.expense', good, NOW)).toBe(false);
    expect(() => requireCan(restrictedCashier, 'entry.expense', good, NOW)).toThrow(AuthzError);
  });

  it('locked capabilities ignore overrides and remain inst_admin only', () => {
    const fullAttempt: Record<string, { allowed: boolean; unconditional: boolean }> = {};
    for (const cap of NON_GRANTABLE_CAPABILITIES) {
      fullAttempt[cap] = { allowed: true, unconditional: true };
    }
    for (const role of ['cashier', 'collector'] as const) {
      const c = ctxOf(role, { rolePermissions: fullAttempt });
      for (const cap of NON_GRANTABLE_CAPABILITIES) {
        expect(can(c, cap, good, NOW)).toBe(false);
      }
    }
  });

  it('inst_admin always keeps every capability even if overrides try to revoke them', () => {
    const denyAll: Record<string, { allowed: boolean; unconditional: boolean }> = {};
    for (const cap of Object.keys(MATRIX)) {
      denyAll[cap] = { allowed: false, unconditional: false };
    }
    const admin = ctxOf('inst_admin', { rolePermissions: denyAll });
    for (const cap of Object.keys(MATRIX)) {
      expect(can(admin, cap, good, NOW)).toBe(true);
    }
  });

  it('conditional capabilities keep default conditions unless unconditional is true', () => {
    const condCollector = ctxOf('collector', {
      rolePermissions: { 'entry.income': { allowed: true, unconditional: false } },
    });
    expect(can(condCollector, 'entry.income', { ...good, headId: 'h2' }, NOW)).toBe(false);
    expect(can(condCollector, 'entry.income', { ...good, entryDate: '2026-03-09' }, NOW)).toBe(false);
    expect(can(condCollector, 'entry.income', good, NOW)).toBe(true);

    const uncondCollector = ctxOf('collector', {
      rolePermissions: { 'entry.income': { allowed: true, unconditional: true } },
    });
    expect(can(uncondCollector, 'entry.income', { headId: 'h2', entryDate: '2026-03-09' }, NOW)).toBe(true);

    const condReverseCollector = ctxOf('collector', {
      rolePermissions: { 'entry.reverse': { allowed: true, unconditional: false } },
    });
    expect(can(condReverseCollector, 'entry.reverse', { createdBy: 'other', postedAt: NOW }, NOW)).toBe(false);
    expect(can(condReverseCollector, 'entry.reverse', { createdBy: ME, postedAt: NOW }, NOW)).toBe(true);
  });

  it('malformed rolePermissions object fails closed', () => {
    const base = ctxOf('cashier');
    const broken = Object.freeze({
      ...base,
      rolePermissions: null as unknown as RolePermissionOverrides,
    });
    expect(can(broken, 'entry.expense', good, NOW)).toBe(false);
    const badEntry = Object.freeze({
      ...base,
      rolePermissions: { 'entry.expense': { allowed: 'yes' } } as unknown as RolePermissionOverrides,
    });
    expect(can(badEntry, 'entry.expense', good, NOW)).toBe(false);
  });
});
