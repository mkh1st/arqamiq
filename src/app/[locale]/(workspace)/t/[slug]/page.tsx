import { AlertTriangle, Clock, Paperclip, Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { WorkspaceLink } from '@/components/layout/workspace-link';
import { buttonVariants } from '@/components/ui/button';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { getUpcomingDueLoans } from '@/server/ledger/loan';
import { getDashboardData } from '@/server/reports/dashboard';

function formatMonthDisplay(ym: string, locale: 'bn' | 'en'): string {
  const dt = new Date(`${ym}-01T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return ym;
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-BD' : 'bn-BD', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export default async function TenantHome({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);
  const lang = locale === 'en' ? 'en' : 'bn';
  const { db, client } = getAuth();
  const showDueLoans = ctx.tenant.modules.loans && ctx.role !== 'collector';
  const [data, dueLoans, t] = await Promise.all([
    getDashboardData(ctx, { db, client }),
    showDueLoans ? getUpcomingDueLoans(ctx, { db, client }) : Promise.resolve([]),
    getTranslations(),
  ]);

  const monthDisplay = formatMonthDisplay(data.monthLabel, lang);
  const countFmt = new Intl.NumberFormat(lang === 'en' ? 'en-IN' : 'bn-BD');
  const hasAlerts = data.pendingTransfersCount > 0 || data.pledgeArrearsCount > 0;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-col gap-1.5">
        <h1 data-testid="tenant-name" className="text-2xl font-semibold text-slate-900">
          {displayName({ name: ctx.tenant.name, nameBn: ctx.tenant.nameBn }, lang)}
        </h1>
        <p className="text-sm text-slate-600">
          <span>{t('tenant.role')}: </span>
          <span data-testid="tenant-role" className="font-semibold text-brand">
            {t(`tenant.roles.${ctx.role}`)}
          </span>
        </p>
      </div>

      {ctx.tenant.status === 'suspended' && (
        <div role="status" data-testid="tenant-suspended" className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900">
          {t('tenant.suspended')}
        </div>
      )}

      {hasAlerts && (
        <section aria-label={t('dashboard.alertsTitle')} className="flex flex-col gap-2">
          {data.pendingTransfersCount > 0 && (
            <div
              role="status"
              data-testid="dash-pending-transfers"
              className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm font-medium text-amber-950"
            >
              <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-amber-700" />
              <span>
                {t('dashboard.pendingTransfers', {
                  count: lang === 'en' ? data.pendingTransfersCount : countFmt.format(data.pendingTransfersCount),
                })}
              </span>
            </div>
          )}
          {data.pledgeArrearsCount > 0 && (
            <div
              role="status"
              data-testid="dash-pledge-arrears"
              className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm font-medium text-amber-950"
            >
              <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-amber-700" />
              <span>
                {t('dashboard.pledgeArrears', {
                  count: lang === 'en' ? data.pledgeArrearsCount : countFmt.format(data.pledgeArrearsCount),
                })}
              </span>
            </div>
          )}
        </section>
      )}

      <section aria-label={t('dashboard.monthSummary', { month: monthDisplay })} className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-medium text-slate-900">{t('dashboard.monthSummary', { month: monthDisplay })}</h2>
          {data.isCollectorScoped && (
            <span className="text-xs font-medium text-slate-600">{t('dashboard.collectorScope')}</span>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div data-testid="dash-month-income" className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4">
            <span className="text-xs font-medium text-slate-600">{t('dashboard.monthIncome')}</span>
            <Money
              value={data.monthIncome}
              locale={lang}
              kind="income"
              kindLabel={t('ui.moneyKind.income')}
              showSign={data.monthIncome !== 0}
              className="text-lg"
            />
          </div>
          <div data-testid="dash-month-expense" className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4">
            <span className="text-xs font-medium text-slate-600">{t('dashboard.monthExpense')}</span>
            <Money
              value={data.monthExpense}
              locale={lang}
              kind="expense"
              kindLabel={t('ui.moneyKind.expense')}
              showSign={data.monthExpense !== 0}
              className="text-lg"
            />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-medium text-slate-900">{t('tenant.funds')}</h2>
          {data.funds.length > 0 && (
            <span className="text-xs text-slate-600">
              {t('dashboard.totalBalance')}:{' '}
              <Money
                value={data.totalLiquid + data.totalInventory}
                locale={lang}
                kind={data.totalLiquid < 0 ? 'expense' : 'neutral'}
                kindLabel={t('ui.moneyKind.neutral')}
                className="text-xs"
              />
            </span>
          )}
        </div>
        {data.funds.length === 0 ? (
          <EmptyState title={t('tenant.noFunds')} />
        ) : (
          <ul data-testid="fund-list" className="flex flex-col gap-2">
            {data.funds.map((f) => (
              <li key={f.id} className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium text-slate-900">
                    {displayName({ name: f.name, nameBn: f.nameBn }, lang)}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    {f.liquid < 0 && (
                      <span
                        data-testid={`fund-negative-badge-${f.code}`}
                        className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800"
                      >
                        <AlertTriangle aria-hidden="true" className="size-3.5" />
                        <span>{t('tenant.overdraftNegativeBadge')}</span>
                      </span>
                    )}
                    <Money
                      value={f.total}
                      locale={lang}
                      kind={f.liquid < 0 ? 'expense' : 'neutral'}
                      kindLabel={t('ui.moneyKind.neutral')}
                    />
                  </div>
                </div>
                {f.inventory > 0 && (
                  <div
                    data-testid={`fund-inventory-breakdown-${f.code}`}
                    className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600"
                  >
                    <span>
                      {t('dashboard.fundCash')}:{' '}
                      <Money value={f.liquid} locale={lang} kind={f.liquid < 0 ? 'expense' : 'neutral'} className="text-xs font-medium" />
                    </span>
                    <span>
                      {t('dashboard.fundGoods')}:{' '}
                      <Money value={f.inventory} locale={lang} kind="goods" kindLabel={t('ui.moneyKind.goods')} className="text-xs font-medium" />
                    </span>
                  </div>
                )}
                {f.liquid < 0 && can(ctx, 'period.manage') && (
                  <WorkspaceLink
                    href={`/${lang}/t/${ctx.tenant.slug}/settings/controls#fund-${encodeURIComponent(f.code)}`}
                    data-testid={`manage-overdraft-${f.code}`}
                    className="inline-flex min-h-11 items-center rounded text-sm font-medium text-brand underline underline-offset-4"
                  >
                    {t('tenant.manageOverdraft')}
                    <span className="sr-only"> · {displayName({ name: f.name, nameBn: f.nameBn }, lang)}</span>
                  </WorkspaceLink>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {showDueLoans && dueLoans.length > 0 && (
        <section
          aria-label={t('dashboard.loansDueTitle')}
          data-testid="dash-loans-due"
          className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="inline-flex items-center gap-1.5 text-base font-semibold text-slate-900">
              <Clock aria-hidden="true" className="size-4 text-amber-700" />
              <span>{t('dashboard.loansDueTitle')}</span>
            </h2>
            <WorkspaceLink
              href={`/${lang}/t/${ctx.tenant.slug}/loans`}
              data-testid="dash-loans-due-all"
              className="inline-flex min-h-11 items-center text-xs font-semibold text-brand underline underline-offset-4"
            >
              {t('dashboard.loansDueViewAll')}
            </WorkspaceLink>
          </div>
          <ul className="flex flex-col gap-2">
            {dueLoans.slice(0, 5).map((item) => {
              const partyDisplay = displayName({ name: item.partyName, nameBn: item.partyNameBn }, lang);
              return (
                <li key={item.id}>
                  <WorkspaceLink
                    href={`/${lang}/t/${ctx.tenant.slug}/loans/${item.id}`}
                    data-testid={`dash-due-loan-${item.id}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 hover:bg-slate-100"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{partyDisplay}</p>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {item.direction === 'borrow' ? t('dashboard.loansDueBorrow') : t('dashboard.loansDueLend')} ·{' '}
                        <span className={item.isOverdue ? 'font-semibold text-expense' : 'text-amber-800'}>
                          {item.isOverdue
                            ? t('dashboard.loansDueOverdue', { date: item.dueOn })
                            : item.isDueToday
                              ? t('dashboard.loansDueToday')
                              : t('dashboard.loansDueUpcoming', { date: item.dueOn })}
                        </span>
                      </p>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums text-slate-900">
                      {formatTaka(item.remainingAmount, lang)}
                    </span>
                  </WorkspaceLink>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <WorkspaceLink href={`/${lang}/t/${ctx.tenant.slug}/uploads`} data-testid="tenant-uploads-link" className={buttonVariants({ size: 'lg', className: 'w-full' })}>
            <Paperclip aria-hidden="true" className="size-4" />
            <span>{t('shell.uploads')}</span>
          </WorkspaceLink>
          <WorkspaceLink href={`/${lang}/t/${ctx.tenant.slug}/entry`} data-testid="dash-new-entry-link" className={buttonVariants({ size: 'lg', variant: 'secondary', className: 'w-full' })}>
            <Plus aria-hidden="true" className="size-4" />
            <span>{t('dashboard.newEntry')}</span>
          </WorkspaceLink>
        </div>
        <WorkspaceLink
          href={`/${lang}/me`}
          data-testid="to-profile"
          className="inline-flex min-h-11 items-center text-sm font-medium text-slate-700 underline underline-offset-4"
        >
          {t('tenant.allInstitutions')}
        </WorkspaceLink>
      </div>
    </main>
  );
}
