import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import { audit } from '@/server/audit';
import { assertWritable, AuthzError, requireCan } from '@/server/auth/rbac';
import { feedbackId, submitFeedbackSchema } from './schemas';

export function listFeedback(ctx: Ctx, deps: TenantDbDeps) {
  requireCan(ctx, 'feedback.submit');
  return createTenantDb(ctx, deps).listFeedback();
}

export function submitFeedback(ctx: Ctx, deps: TenantDbDeps, input: unknown) {
  return writeFeedback(ctx, deps, async (w) => {
    const values = submitFeedbackSchema.parse(input);
    const row = await w.insert(tables.feedback, { ...values, userId: ctx.user.id });
    await audit(w, ctx, {
      action: 'feedback.submit', entityType: 'feedback', entityId: row.id,
      after: { type: row.type, rating: row.rating, status: row.status },
    });
    return row.id;
  });
}

export function voteForFeedback(ctx: Ctx, deps: TenantDbDeps, input: unknown) {
  return writeFeedback(ctx, deps, async (w) => {
    const id = feedbackId.parse(input);
    if (await w.voteForFeedback(id)) await audit(w, ctx, {
      action: 'feedback.vote', entityType: 'feedback', entityId: id,
    });
  });
}

async function writeFeedback<Result>(
  ctx: Ctx,
  deps: TenantDbDeps,
  mutate: (writer: TenantWriter) => Promise<Result>,
) {
  requireCan(ctx, 'feedback.submit');
  assertWritable(ctx);
  return createTenantDb(ctx, deps).write(async (writer) => {
    if ((await writer.tenantMeta()).status !== 'active') throw new AuthzError('TENANT_SUSPENDED');
    return mutate(writer);
  });
}
