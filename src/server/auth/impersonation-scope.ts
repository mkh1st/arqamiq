import type { Ctx, CtxUser } from '@/db/repo';

export function applyImpersonation(
  ctx: Ctx,
  actor: CtxUser,
  access: { id: string; tenantId: string; targetUserId: string; mode: 'read' | 'write'; originalSessionId: string },
): Ctx | null {
  if (access.tenantId !== ctx.tenant.id || access.targetUserId !== ctx.user.id || actor.id === ctx.user.id) return null;
  return Object.freeze({
    ...ctx,
    actor: Object.freeze({ ...actor }),
    impersonation: Object.freeze({ id: access.id, mode: access.mode, originalSessionId: access.originalSessionId }),
    writable: ctx.writable && access.mode === 'write',
  });
}
