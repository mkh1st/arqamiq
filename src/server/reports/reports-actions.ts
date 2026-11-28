'use server';

import { headers } from 'next/headers';
import { z } from 'zod';
import { auditExport } from '@/server/audit';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { loadReportsWorkspace, type ReportsWorkspaceDto } from './reports';

const exportAuditSchema = z.object({
  format: z.enum(['pdf', 'xlsx']),
  report: z.string().trim().min(1).max(32),
  range: z.string().trim().min(1).max(32),
  dateFrom: z.string().trim().max(32).nullable().optional().default(null),
  dateTo: z.string().trim().max(32).nullable().optional().default(null),
  fundId: z.string().trim().max(64).nullable().optional().default(null),
  year: z.number().int().min(2000).max(2100).nullable().optional().default(null),
  hideReversed: z.boolean().optional().default(true),
  locale: z.enum(['bn', 'en']).optional(),
});

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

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

/**
 * Records an audit log entry when a user exports a report (e.g. client-side PDF).
 * Does NOT call `assertWritable(ctx)` so exports during read-only impersonation are permitted and audited.
 */
export async function recordReportExportAuditAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<{ recorded: true }>> {
  const ctx = await getCtx(slug);

  const parsed = exportAuditSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]>,
    };
  }

  try {
    requireCan(ctx, 'report.own');
    const { db } = getAuth();
    const hdrs = await headers();
    await auditExport(db, ctx, {
      action: 'report.export',
      entityType: 'report',
      entityId: parsed.data.report,
      before: null,
      after: {
        ...parsed.data,
        impersonated: Boolean(ctx.impersonation),
      },
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
    return { ok: true, data: { recorded: true } };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'reports.export.audit',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}
