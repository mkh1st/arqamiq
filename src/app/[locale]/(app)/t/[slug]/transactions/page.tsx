import { getTranslations } from 'next-intl/server';
import { TransactionsView, type AppliedFilters, type TxDateRangePreset } from '@/components/transactions/transactions-view';
import { ErrorState } from '@/components/ui/states';
import { isEntryDate, todayDhaka } from '@/lib/date';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { getTransactionFilterOptions, listTransactions } from '@/server/ledger/transactions';

function firstStr(val: string | string[] | undefined): string {
  return typeof val === 'string' ? val.trim() : '';
}

function resolveTxDateRange(
  rawRange: string,
  rawFrom: string,
  rawTo: string,
  today: string,
): { range: TxDateRangePreset; dateFrom: string; dateTo: string } {
  if (rawRange === 'today') {
    return { range: 'today', dateFrom: today, dateTo: today };
  }
  if (rawRange === 'month') {
    return { range: 'month', dateFrom: `${today.slice(0, 7)}-01`, dateTo: today };
  }
  if (rawRange === 'year') {
    return { range: 'year', dateFrom: `${today.slice(0, 4)}-01-01`, dateTo: today };
  }
  const from = isEntryDate(rawFrom) ? rawFrom : '';
  const to = isEntryDate(rawTo) ? rawTo : '';
  if (rawRange === 'custom' || from || to) {
    return { range: 'custom', dateFrom: from, dateTo: to };
  }
  return { range: 'all', dateFrom: '', dateTo: '' };
}

export default async function TenantTransactionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, slug } = await params;
  const sp = await searchParams;
  const ctx = await getCtx(slug);
  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('transactions');
  const tErr = await getTranslations('errors.ledger');
  const { db, client } = getAuth();

  const rawType = firstStr(sp.type);
  const type: AppliedFilters['type'] =
    rawType === 'income' || rawType === 'expense' || rawType === 'reversal' ? rawType : 'all';

  const today = todayDhaka();
  const { range, dateFrom, dateTo } = resolveTxDateRange(
    firstStr(sp.range),
    firstStr(sp.from),
    firstStr(sp.to),
    today,
  );

  const applied: AppliedFilters = {
    search: firstStr(sp.q).slice(0, 100),
    fundId: firstStr(sp.fund),
    headId: firstStr(sp.head),
    type,
    range,
    dateFrom,
    dateTo,
  };

  const [options, pageRes] = await Promise.all([
    getTransactionFilterOptions(ctx, { db, client }),
    listTransactions(ctx, { db, client }, {
      search: applied.search || null,
      fundId: applied.fundId || null,
      headId: applied.headId || null,
      type: applied.type,
      dateFrom: applied.dateFrom || null,
      dateTo: applied.dateTo || null,
      limit: 20,
    }),
  ]);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-1">
        <h1 data-testid="tx-page-title" className="text-xl font-semibold text-slate-900">
          {t('title')}
        </h1>
        {options.isCollector && (
          <p data-testid="tx-collector-scope-note" className="text-sm text-slate-600">
            {t('subtitleOwn')}
          </p>
        )}
      </header>

      {pageRes.ok ? (
        <TransactionsView
          key={JSON.stringify(applied)}
          slug={ctx.tenant.slug}
          locale={lang}
          today={today}
          options={options}
          initialFilters={applied}
          initialPage={pageRes.data}
        />
      ) : (
        <ErrorState title={tErr('SERVER_ERROR')} />
      )}
    </main>
  );
}
