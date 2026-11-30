import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { listPlatformFeedback, resolveCtx, updatePlatformFeedback, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { createInstitution } from '@/server/tenants/signup';
import { listFeedback, submitFeedback, voteForFeedback } from './service';

const dir = mkdtempSync(path.join(tmpdir(), 'aq-feedback-'));
const client = createClient({ url: pathToFileURL(path.join(dir, 'feedback.db')).href });
const db = drizzle(client, { schema });
const deps = { db, client, secret: 'feedback-service-tests-only-secret' };

async function institution(slug: string) {
  const user: CtxUser = { id: slug, email: slug + '@example.org', mobile: null, name: slug, locale: 'en' };
  await db.insert(schema.users).values({ ...user, email: user.email! });
  const result = await createInstitution(deps, user, {
    name: slug, address: 'Dhaka, Bangladesh', mobile: '01712345678', slug,
    idempotencyKey: 'feedback-test-' + slug,
  }, 'en');
  expect(result.ok).toBe(true);
  return (await resolveCtx(db, user, slug))!;
}

beforeAll(async () => { await migrateDb(client); }, 60_000);
afterAll(async () => {
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 150));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
  }
});

it('isolates messages and votes, blocks read-only and collector writes, and audits one vote per person', async () => {
  const a = await institution('feedback-first');
  const b = await institution('feedback-second');
  const input = { type: 'review', title: 'Useful feature', body: 'Our staff like it.', rating: 4 } as const;
  await expect(submitFeedback({ ...a, role: 'collector' }, deps, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(submitFeedback({ ...a, writable: false }, deps, input)).rejects.toMatchObject({ code: 'READ_ONLY' });
  await expect(submitFeedback(a, deps, { ...input, rating: 6 })).rejects.toThrow();
  const cashier = { ...a.user, id: 'feedback-cashier', email: 'cashier@example.org' };
  await db.insert(schema.users).values(cashier);
  await db.insert(schema.memberships).values({
    tenantId: a.tenant.id, userId: cashier.id, role: 'cashier', status: 'active',
  });
  const cashierCtx = await resolveCtx(db, cashier, a.tenant.slug);
  expect(cashierCtx?.role).toBe('cashier');
  const id = await submitFeedback(cashierCtx!, deps, input);
  await expect(listFeedback(b, deps)).resolves.toEqual([]);
  await expect(voteForFeedback(b, deps, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await Promise.all([voteForFeedback(a, deps, id), voteForFeedback(a, deps, id)]);
  expect(await listFeedback(a, deps)).toMatchObject([{ id, votes: 1, voted: true, rating: 4 }]);
  const votes = await db.select().from(schema.auditLogs).where(and(
    eq(schema.auditLogs.tenantId, a.tenant.id), eq(schema.auditLogs.action, 'feedback.vote'),
  ));
  expect(votes).toHaveLength(1);
  expect(votes[0]).toMatchObject({ actorUserId: a.user.id, entityId: id });

  await expect(listPlatformFeedback(deps, b.user.id)).resolves.toBeNull();
  await expect(updatePlatformFeedback(deps, b.user.id, id, 'done', 'Unapproved')).resolves.toBe('FORBIDDEN');
  await db.update(schema.users).set({ isSuperAdmin: true }).where(eq(schema.users.id, b.user.id));
  await expect(listPlatformFeedback(deps, b.user.id)).resolves.toMatchObject([{ id, tenantName: a.tenant.name }]);
  await expect(updatePlatformFeedback(deps, b.user.id, id, 'done', 'Reviewed')).resolves.toBe('OK');
  await expect(listFeedback(a, deps)).resolves.toMatchObject([{ id, status: 'done', adminReply: 'Reviewed' }]);
  await expect(listFeedback(b, deps)).resolves.toEqual([]);
  const replies = await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, 'feedback.respond'));
  expect(replies).toMatchObject([{ tenantId: a.tenant.id, actorUserId: b.user.id, entityId: id }]);
  await db.update(schema.tenants).set({ status: 'suspended' }).where(eq(schema.tenants.id, a.tenant.id));
  await expect(listFeedback(a, deps)).resolves.toMatchObject([{ id }]);
  await expect(submitFeedback(a, deps, input)).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
});
