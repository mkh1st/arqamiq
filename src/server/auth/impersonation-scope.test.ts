import { describe, expect, it } from 'vitest';
import type { Ctx } from '@/db/repo';
import { applyImpersonation } from './impersonation-scope';

const actor = { id: 'admin', name: 'Admin', mobile: null, email: null, locale: 'en' as const };
const target = { ...actor, id: 'target' };
const ctx = {
  actor: target,
  user: target,
  tenant: { id: 'one', status: 'active' },
  writable: true,
  impersonation: null,
} as Ctx;

describe('impersonation tenant scope', () => {
  it('binds the effective user to one tenant and preserves suspension', () => {
    const imp = { id: 'access', originalSessionId: 'original', tenantId: 'one', targetUserId: 'target', mode: 'read' as const };
    expect(applyImpersonation(ctx, actor, imp)).toMatchObject({ actor, user: target, writable: false });
    expect(applyImpersonation(ctx, actor, { ...imp, tenantId: 'two' })).toBeNull();
    expect(applyImpersonation(ctx, actor, { ...imp, targetUserId: 'other' })).toBeNull();
    expect(applyImpersonation(ctx, actor, { ...imp, mode: 'write' })?.writable).toBe(true);
    expect(applyImpersonation({ ...ctx, writable: false }, actor, { ...imp, mode: 'write' })?.writable).toBe(false);
  });
});
