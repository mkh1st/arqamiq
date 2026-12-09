import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ReportsView } from '@/components/reports/reports-view';
import { ErrorState } from '@/components/ui/states';
import { readPublishedLogo } from '@/db/repo';
import { displayName } from '@/lib/display-name';
import { getAuth } from '@/server/auth/auth';
import { institutionLogoUrl } from '@/lib/institution-logo';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import {
  loadReportsWorkspace,
  RANGE_PRESETS,
  REPORT_KINDS,
  type RangePreset,
  type ReportKind,
} from '@/server/reports/reports';

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function firstStr(val: string | string[] | undefined): string {
  return typeof val === 'string' ? val.trim() : '';
}

export default async function TenantReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, slug } = await params;
  const sp = await searchParams;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'report.all') && !can(ctx, 'report.own')) {
    notFound();
  }
  const lang = locale === 'en' ? 'en' : 'bn';
  const [t, tErr] = await Promise.all([
    getTranslations('reports'),
    getTranslations('errors.ledger'),
  ]);
  const { db, client } = getAuth();

  const rawTab = firstStr(sp.tab);
  const report = (REPORT_KINDS as readonly string[]).includes(rawTab)
    ? (rawTab as ReportKind)
    : undefined;

  const rawRange = firstStr(sp.range);
  const range: RangePreset = (RANGE_PRESETS as readonly string[]).includes(rawRange)
    ? (rawRange as RangePreset)
    : 'month';

  const rawYear = firstStr(sp.year);
  const parsedYear = rawYear ? Number(rawYear) : NaN;
  const year =
    Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100 ? parsedYear : null;

  const rawHide = firstStr(sp.hideReversed);
  const hideReversed = rawHide === '0' || rawHide === 'false' ? false : true;

  const [res, logo] = await Promise.all([loadReportsWorkspace(ctx, { db, client }, {
    report,
    range,
    dateFrom: firstStr(sp.from) || null,
    dateTo: firstStr(sp.to) || null,
    fundId: firstStr(sp.fund) || null,
    year,
    hideReversed,
    locale: lang,
  }), readPublishedLogo(db, ctx.tenant.slug)]);

  const isCollector = !can(ctx, 'report.all');
  const institutionName = displayName({ name: ctx.tenant.name, nameBn: ctx.tenant.nameBn }, lang);

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="reports-page-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        <p data-testid="reports-page-subtitle" className="text-sm text-slate-600">
          {isCollector ? t('collectorSubtitle') : t('subtitle')}
        </p>
      </header>

      {res.ok ? (
        <ReportsView
          slug={ctx.tenant.slug}
          locale={lang}
          institutionName={institutionName}
          logoSrc={logo?.key ? institutionLogoUrl(ctx.tenant.slug) : undefined}
          initialData={res.data}
        />
      ) : (
        <ErrorState
          title={KNOWN_ERRORS.has(res.code) ? tErr(res.code as LedgerErrorCode) : t('common.loadError')}
        />
      )}
    </main>
  );
}
