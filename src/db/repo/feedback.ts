import { and, desc, eq, sql } from 'drizzle-orm';
import { feedback, feedbackVotes, tenants, users } from '../schema';
import { withWrite, type Db } from '../write';
import { insertAuditRow } from './audit';
import type { TenantDbDeps } from './tenant-db';

export type FeedbackStatus = typeof feedback.$inferSelect.status;

const fields = {
  id: feedback.id,
  type: feedback.type,
  title: feedback.title,
  body: feedback.body,
  rating: feedback.rating,
  status: feedback.status,
  adminReply: feedback.adminReply,
  votes: sql<number>`(select count(*) from ${feedbackVotes} where ${feedbackVotes.feedbackId} = ${feedback.id})`.mapWith(Number),
};

export function listTenantFeedback(db: Db, tenantId: string, userId: string) {
  const voted = sql`exists(select 1 from ${feedbackVotes} where ${feedbackVotes.feedbackId} = ${feedback.id} and ${feedbackVotes.userId} = ${userId})`;
  return db.select({ ...fields, voted: voted.mapWith(Boolean) }).from(feedback)
    .where(eq(feedback.tenantId, tenantId)).orderBy(desc(feedback.createdAt), desc(feedback.id));
}

export async function insertFeedbackVote(db: Db, feedbackId: string, userId: string): Promise<boolean> {
  const inserted = await db.insert(feedbackVotes).values({ feedbackId, userId })
    .onConflictDoNothing().returning({ feedbackId: feedbackVotes.feedbackId });
  return inserted.length > 0;
}

async function activeSuperAdmin(db: Db, userId: string): Promise<boolean> {
  const [actor] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.id, userId), eq(users.isSuperAdmin, true), eq(users.isActive, true)));
  return Boolean(actor);
}

export async function listPlatformFeedback({ client }: TenantDbDeps, userId: string) {
  return withWrite(client, async (tx) => {
    if (!(await activeSuperAdmin(tx, userId))) return null;
    const rows = await tx.select({ ...fields, tenantName: tenants.name, tenantNameBn: tenants.nameBn })
      .from(feedback).innerJoin(tenants, eq(tenants.id, feedback.tenantId))
      .orderBy(desc(feedback.createdAt), desc(feedback.id));
    await insertAuditRow(tx, {
      tenantId: null, actorUserId: userId, effectiveUserId: userId, impersonationSessionId: null,
      action: 'feedback.platform.read', entityType: 'feedback', entityId: null,
      before: null, after: { count: rows.length }, ipAddress: null, userAgent: null,
    });
    return rows;
  });
}

export async function updatePlatformFeedback(
  { client }: TenantDbDeps, userId: string, id: string, status: FeedbackStatus, adminReply: string | null,
) {
  return withWrite(client, async (tx) => {
    if (!(await activeSuperAdmin(tx, userId))) return 'FORBIDDEN';
    const [previous] = await tx.select({
      tenantId: feedback.tenantId, status: feedback.status, adminReply: feedback.adminReply,
    }).from(feedback).where(eq(feedback.id, id));
    if (!previous) return 'NOT_FOUND';
    if (previous.status === status && previous.adminReply === adminReply) return 'OK';
    await tx.update(feedback).set({ status, adminReply, updatedAt: new Date() }).where(eq(feedback.id, id));
    await insertAuditRow(tx, {
      tenantId: previous.tenantId, actorUserId: userId, effectiveUserId: userId, impersonationSessionId: null,
      action: 'feedback.respond', entityType: 'feedback', entityId: id,
      before: { status: previous.status, hadReply: Boolean(previous.adminReply) },
      after: { status, hasReply: Boolean(adminReply) }, ipAddress: null, userAgent: null,
    });
    return 'OK';
  });
}
