import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DonorsView } from '@/components/donors/donors-view';
import { createTenantDb, tables } from '@/db/repo';
import { Link } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { formatPaperSlipDisplay } from '@/lib/receipt-book-page';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { toDonorDto } from '@/server/donors/service';

const PAGE_SIZE = 50;

export default async function DonorHistoryPage({
  params, searchParams,
}: {
  params: Promise<{ locale: string; slug: string; id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const { locale, slug, id } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'donor.quickadd')) notFound();
  const canViewHistory = can(ctx, 'report.all');

  const db = createTenantDb(ctx, getAuth());
  const number = Number((await searchParams).page);
  const page = Number.isSafeInteger(number) && number > 0 && number <= Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE) ? number : 1;
  const [donor, entries, t, types] = await Promise.all([
    db.get(tables.donors, id),
    canViewHistory ? db.listDonorEntries(id, (page - 1) * PAGE_SIZE, PAGE_SIZE + 1) : Promise.resolve([]),
    getTranslations('donors'),
    getTranslations('transactions.types'),
  ]);
  if (!donor) notFound();
  const lang = locale === 'bn' ? 'bn' : 'en';
  const base = `/t/${ctx.tenant.slug}/donors`;
  const history = `${base}/${id}`;
  const columns = ['date', 'type', 'amount', 'paymentMethod', 'slipNumber', 'note'] as const;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 sm:p-6">
      <Link className="self-start py-2 text-sm text-brand underline" href={base}>{t('title')}</Link>
      <h1 className="text-xl font-semibold">{displayName(donor, lang)}</h1>
      <DonorsView detail slug={ctx.tenant.slug} locale={lang} writable={ctx.writable}
        canManage={can(ctx, 'donor.manage')} canResetPin={can(ctx, 'donor.pin.reset')} initialDonors={[toDonorDto(donor)]} />
      {canViewHistory && (entries.length === 0 ? <p>{t('history.empty')}</p> : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{t('history.title')}</caption>
            <thead className="bg-slate-50">
              <tr>{columns.map((column) => (
                <th key={column} className="px-3 py-2" scope="col">{t(`history.${column}`)}</th>
              ))}</tr>
            </thead>
            <tbody className="divide-y">
              {entries.slice(0, PAGE_SIZE).map((entry) => (
                <tr key={entry.id}>
                  <td className="whitespace-nowrap px-3 py-2">{entry.entryDate}</td>
                  <td className="px-3 py-2">{types(entry.type)}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatTaka(entry.amount, lang)}</td>
                  <td className="break-words px-3 py-2">{entry.paymentMethod}</td>
                  <td className="break-words px-3 py-2">{formatPaperSlipDisplay(entry.slipNumber, entry.receiptBookNumber, lang)}</td>
                  <td className="break-words px-3 py-2">{entry.memo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {canViewHistory && <div className="flex gap-4 text-sm text-brand underline">
        {page > 1 && <Link className="py-2" href={`${history}?page=${page - 1}`}>{t('history.previous')}</Link>}
        {entries.length > PAGE_SIZE && <Link className="py-2" href={`${history}?page=${page + 1}`}>{t('history.next')}</Link>}
      </div>}
    </main>
  );
}
