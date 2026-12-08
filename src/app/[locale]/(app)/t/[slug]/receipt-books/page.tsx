import { getTranslations } from 'next-intl/server';
import { ReceiptBookForm } from '@/components/receipt/receipt-book-form';
import { Link } from '@/i18n/navigation';
import { formatTaka } from '@/lib/money';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { readRegister } from '@/server/receipt-books/service';

type Query = Record<string, string | string[] | undefined>;
const single = (value: Query[string]) => typeof value === 'string' ? value : '';

export default async function ReceiptBooksPage({ params, searchParams }: {
  params: Promise<{ slug: string; locale: string }>;
  searchParams: Promise<Query>;
}) {
  const { slug, locale } = await params;
  const ctx = await getCtx(slug);
  const [register, t, query] = await Promise.all([readRegister(ctx, getAuth()), getTranslations('receiptBooks'), searchParams]);
  const canEdit = ctx.writable && can(ctx, 'receipt_book.manage');
  const lang = locale === 'en' ? 'en' : 'bn';
  const number = new Intl.NumberFormat(lang, { useGrouping: false });
  const dates = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' });
  const nameByMembership = new Map(register.members.map((row) => [row.membershipId, row.name]));
  const nameByUser = new Map(register.members.map((row) => [row.userId, row.name]));
  const activeMembers = register.members.filter(({ status }) => status === 'active')
    .map(({ membershipId, name }) => ({ id: membershipId, label: name }));
  const status = single(query.status);
  const member = single(query.member);
  const search = single(query.book).normalize('NFKC').trim().toUpperCase();
  const books = register.books.filter((book) => !register.viewAll || (
    (!status || book.status === status) && (!member || book.assignments.some(({ membershipId }) => membershipId === member))
    && (!search || book.bookNumber.includes(search))
  ));
  const pageRange = (from: number, to: number) => t('pageRange', { from: number.format(from), to: number.format(to) });

  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        {canEdit && <ReceiptBookForm slug={slug} mode={{ action: 'create' }} />}
      </div>
      {register.viewAll && (
        <form className="grid gap-2 rounded-xl border bg-white p-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm">{t('bookNumber')}
            <input name="book" defaultValue={single(query.book)} maxLength={60} className="min-h-12 min-w-0 rounded-lg border px-3 text-base" />
          </label>
          <label className="grid gap-1 text-sm">{t('status')}
            <select name="status" defaultValue={status} className="min-h-12 min-w-0 rounded-lg border px-3 text-base">
              <option value="">{t('all')}</option>
              {(['available', 'assigned', 'completed'] as const).map((state) => <option key={state} value={state}>{t(state)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t('receiver')}
            <select name="member" defaultValue={member} className="min-h-12 min-w-0 rounded-lg border px-3 text-base">
              <option value="">{t('all')}</option>
              {register.members.map((row) => <option key={row.membershipId} value={row.membershipId}>{row.name}</option>)}
            </select>
          </label>
          <button className="min-h-11 rounded-lg border px-3 text-sm font-medium">{t('filter')}</button>
        </form>
      )}
      {books.length === 0 && <p className="rounded-xl border bg-white p-4 text-sm text-slate-600">{t('empty')}</p>}
      {books.map((book) => {
        const current = book.assignments.find(({ status }) => status === 'active');
        const nextPage = book.assignments.reduce((page, row) => Math.max(page, (row.lastUsedPage ?? 0) + 1), book.pageFrom);
        return (
          <section key={book.id} data-testid="receipt-book-row" className="grid min-w-0 gap-3 rounded-xl border bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="break-words font-semibold">{book.bookNumber}</h2>
                <p className="text-sm text-slate-600">{pageRange(current?.pageFrom ?? book.pageFrom, book.pageTo)}</p>
              </div>
              <p className="text-sm font-medium" data-testid="receipt-book-status">{t(book.status)}</p>
            </div>
            {current?.summary && <div className="grid gap-1 text-sm">
              {register.viewAll && <p>{t('receivedBy', { name: nameByMembership.get(current.membershipId) ?? t('none') })}</p>}
              <p>{t('usage', { used: number.format(current.summary.pages.length), remaining: number.format(current.pageTo - current.pageFrom + 1 - current.summary.pages.length) })}</p>
              <p>{current.summary.amount === null ? t('result.amountTooLarge') : t('collected', { amount: formatTaka(current.summary.amount, lang) })}</p>
            </div>}
            {register.viewAll && <p className="text-sm">{t('returnedTotal', { amount: formatTaka(book.totalCollectedAmount, lang) })}</p>}
            {canEdit && book.status === 'available' && <ReceiptBookForm slug={slug}
              mode={{ action: 'assign', bookId: book.id, from: nextPage, to: book.pageTo, members: activeMembers }} />}
            {canEdit && current?.summary && current.verification && <ReceiptBookForm slug={slug} mode={{
              action: 'return', assignmentId: current.id, from: current.pageFrom, to: current.pageTo,
              pages: current.summary.pages, amount: current.summary.amount, verification: current.verification,
            }} />}
            {register.viewAll && book.assignments.length > 0 && (
              <details>
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">{t('history')}</summary>
                <ol className="grid gap-2 border-t pt-2">
                  {book.assignments.map((row) => <li key={row.id} className="grid gap-1 break-words text-sm">
                    <p className="font-medium">{nameByMembership.get(row.membershipId)} · {pageRange(row.pageFrom, row.pageTo)}</p>
                    <p>{t('assignedEvent', { name: nameByUser.get(row.assignedBy) ?? t('none'), date: dates.format(row.assignedAt) })}</p>
                    {row.returnedAt && row.returnedBy && row.amountCollected !== null && <>
                      <p>{t('returnedEvent', { name: nameByUser.get(row.returnedBy) ?? t('none'), date: dates.format(row.returnedAt) })}</p>
                      <p>{row.lastUsedPage === null ? t('unused') : t('lastPageValue', { page: number.format(row.lastUsedPage) })}</p>
                      <p>{t('collected', { amount: formatTaka(row.amountCollected, lang) })}</p>
                    </>}
                    {row.returnNote && <p>{row.returnNote}</p>}
                    {row.summary?.receipts.map(({ id, page }) => (
                      <Link key={id} href={`/t/${slug}/receipts/${id}`} className="inline-flex min-h-11 items-center text-brand underline">
                        {t('entryLink', { page: number.format(page) })}
                      </Link>
                    ))}
                  </li>)}
                </ol>
              </details>
            )}
          </section>
        );
      })}
    </main>
  );
}
