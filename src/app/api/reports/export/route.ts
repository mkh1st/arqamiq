import { resolveRequestCtx } from '@/server/auth/request-scope';
import { displayName } from '@/lib/display-name';
import { buildExportFilename } from '@/lib/reports/export-labels';
import { buildReportWorkbookBuffer } from '@/lib/xlsx/report-xlsx';
import { auditExport } from '@/server/audit';
import { getAuth } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { loadReportsWorkspace } from '@/server/reports/reports';

export const runtime = 'nodejs';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

function parseBoolParam(raw: string | null, fallback: boolean): boolean {
  if (raw === null || raw === '') return fallback;
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return fallback;
}

/**
 * GET /api/reports/export
 * Streams an Excel (.xlsx) workbook for any authorized report in `/t/[slug]/reports`.
 *  - unauthenticated -> 401
 *  - non-member / unknown slug -> 404 (no tenant-existence oracle)
 *  - collector requesting restricted report -> 403
 *  - read-only impersonation / suspended tenant -> allowed and audited (`report.export`)
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) {
    return Response.json({ ok: false, code: 'UNAUTHENTICATED' }, { status: 401 });
  }
  if (user.mustChangePassword) {
    return Response.json({ ok: false, code: 'FORBIDDEN' }, { status: 403 });
  }

  const url = new URL(req.url);
  const sp = url.searchParams;
  const slug = (sp.get('slug') ?? '').trim();
  if (!slug) {
    return Response.json({ ok: false, code: 'INVALID_INPUT', fieldErrors: { slug: ['required'] } }, { status: 400 });
  }

  let db;
  let client;
  try {
    ({ db, client } = getAuth());
  } catch (err) {
    console.error({ action: 'reports.export.db', error: err instanceof Error ? err.message : String(err) });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 503 });
  }

  const ctx = await resolveRequestCtx(user, slug, req.headers);
  if (!ctx) {
    return Response.json({ ok: false, code: 'NOT_FOUND' }, { status: 404 });
  }

  const rawReport = sp.get('report')?.trim() || undefined;
  const rawRange = sp.get('range')?.trim() || undefined;
  const rawDateFrom = sp.get('dateFrom')?.trim() || null;
  const rawDateTo = sp.get('dateTo')?.trim() || null;
  const pledgeAsOf = sp.get('pledgeAsOf') ?? undefined;
  const rawFundId = sp.get('fundId')?.trim() || null;
  const rawYear = sp.get('year')?.trim();
  const parsedYear = rawYear ? Number(rawYear) : null;
  const rawLocale = sp.get('locale')?.trim();
  const localeParam = rawLocale === 'bn' || rawLocale === 'en' ? rawLocale : undefined;
  const hideReversed = parseBoolParam(sp.get('hideReversed'), true);

  if (rawYear && (!Number.isInteger(parsedYear) || parsedYear === null)) {
    return Response.json({ ok: false, code: 'INVALID_INPUT', fieldErrors: { year: ['invalid'] } }, { status: 400 });
  }

  const workspaceRes = await loadReportsWorkspace(ctx, { db, client }, {
    report: rawReport,
    range: rawRange,
    dateFrom: rawDateFrom,
    dateTo: rawDateTo,
    fundId: rawFundId,
    year: parsedYear,
    hideReversed,
    locale: localeParam,
  }, new Date(), { pledgeAsOf });

  if (!workspaceRes.ok) {
    const status =
      workspaceRes.code === 'FORBIDDEN'
        ? 403
        : workspaceRes.code === 'NOT_FOUND'
          ? 404
          : workspaceRes.code === 'INVALID_INPUT'
            ? 400
            : 500;
    return Response.json(workspaceRes, { status });
  }

  const workspace = workspaceRes.data;
  const exportLocale = workspace.filters.locale;
  const institutionName = displayName(
    { name: ctx.tenant.name, nameBn: ctx.tenant.nameBn },
    exportLocale,
  );

  const buffer = await buildReportWorkbookBuffer(workspace, {
    locale: exportLocale,
    institutionName,
  });

  await auditExport(db, ctx, {
    action: 'report.export',
    entityType: 'report',
    entityId: workspace.filters.report,
    before: null,
    after: {
      format: 'xlsx',
      report: workspace.filters.report,
      range: workspace.filters.range,
      dateFrom: workspace.filters.dateFrom,
      dateTo: workspace.filters.dateTo,
      fundId: workspace.filters.fundId,
      year: workspace.filters.year,
      hideReversed: workspace.filters.hideReversed,
      ...(workspace.filters.report === 'pledge' ? { pledgeAsOf: workspace.today } : {}),
      locale: exportLocale,
      impersonated: Boolean(ctx.impersonation),
    },
    ipAddress: clientIp(req.headers),
    userAgent: req.headers.get('user-agent'),
  });

  const dateTag =
    workspace.filters.report === 'pledge'
      ? String(workspace.filters.year)
      : `${workspace.filters.dateFrom}_${workspace.filters.dateTo}`;
  const filename = buildExportFilename(ctx.tenant.slug, workspace.filters.report, dateTag, 'xlsx');

  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
