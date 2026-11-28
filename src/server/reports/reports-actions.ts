'use server';

import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { loadReportsWorkspace, type ReportsWorkspaceDto } from './reports';

/**
 * Server Action wrapper to fetch any of the 7 institution reports on `/t/[slug]/reports`.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function fetchReportsAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<ReportsWorkspaceDto>> {
  const ctx = await getCtx(slug);

  try {
    requireCan(ctx, 'report.own');
    const { db, client } = getAuth();
    return await loadReportsWorkspace(ctx, { db, client }, input);
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'reports.fetch.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}
