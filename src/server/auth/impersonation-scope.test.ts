import { describe, expect, it } from 'vitest';
import type { Ctx } from '@/db/repo';
import { applyImpersonation } from './impersonation-scope';
import { accessReason } from './impersonation-store';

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

  it('rejects Unicode whitespace/ZWSP padding in accessReason and trims valid reasons', () => {
    expect(accessReason.safeParse('\n\t\u200B\u00A0   \u200B\r\n   ').success).toBe(false);
    expect(accessReason.safeParse('\u200Bshort\u00A0   ').success).toBe(false);
    const parsed = accessReason.safeParse('\u200B  Support ticket #789  \n\u00A0');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toBe('Support ticket #789');
  });
});
