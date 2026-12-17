import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ReceiptBookForm } from '@/components/receipt/receipt-book-form';
import { Link } from '@/i18n/navigation';
import { formatTaka } from '@/lib/money';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { readRegister } from '@/server/receipt-books/service';

export default async function ReceiptBookLedgerPage({ params }: {
  params: Promise<{ slug: string; locale: string; bookId: string }>;
}) {
  const { slug, locale, bookId } = await params;
  const ctx = await getCtx(slug);
  const [register, t, types] = await Promise.all([
    readRegister(ctx, getAuth(), bookId), getTranslations('receiptBooks'), getTranslations('transactions.types'),
  ]);
  const [book] = register.books;
  if (!book) notFound();

  const lang = locale === 'en' ? 'en' : 'bn';
  const number = new Intl.NumberFormat(lang, { useGrouping: false });
  const dates = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' });
  const nameByMembership = new Map(register.members.map((row) => [row.membershipId, row.name]));
  const nameByUser = new Map(register.members.map((row) => [row.userId, row.name]));
  const pageRange = (from: number, to: number) => t('pageRange', { from: number.format(from), to: number.format(to) });
  const canComplete = book.status === 'available' && ctx.writable && ctx.role !== 'collector' && can(ctx, 'receipt_book.manage');

  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 p-4 sm:p-6">
      <Link href={`/t/${slug}/receipt-books`} className="inline-flex min-h-11 items-center text-brand underline">{t('title')}</Link>
      <section className="grid min-w-0 gap-2 rounded-xl border bg-white p-4">
        <h1 className="break-words text-xl font-semibold">{t('ledgerTitle', { book: book.bookNumber })}</h1>
        <p>{pageRange(book.pageFrom, book.pageTo)} · {t(book.status)}</p>
        {register.viewAll && <p>{t('returnedTotal', { amount: formatTaka(book.totalCollectedAmount, lang) })}</p>}
        {canComplete && <div><ReceiptBookForm slug={slug} mode={{ action: 'complete', bookId: book.id }} /></div>}
      </section>
      <section className="grid gap-2 rounded-xl border bg-white p-4">
        <h2 className="font-semibold">{t('history')}</h2>
        {book.assignments.length === 0 ? <p>{t('noAssignments')}</p> : (
          <ol className="grid gap-2 border-t pt-2">
            {book.assignments.map((row) => <li key={row.id} className="grid gap-1 break-words text-sm">
              <p className="font-medium">{nameByMembership.get(row.membershipId) ?? t('none')} · {pageRange(row.pageFrom, row.pageTo)}</p>
              <p>{t('assignedEvent', { name: nameByUser.get(row.assignedBy) ?? t('none'), date: dates.format(row.assignedAt) })}</p>
              {row.returnedAt && row.returnedBy && row.amountCollected !== null && <>
                <p>{t('returnedEvent', { name: nameByUser.get(row.returnedBy) ?? t('none'), date: dates.format(row.returnedAt) })}</p>
                <p>{row.lastUsedPage === null ? t('unused') : t('lastPageValue', { page: number.format(row.lastUsedPage) })}</p>
                <p>{t('collected', { amount: formatTaka(row.amountCollected, lang) })}</p>
              </>}
              {row.status === 'active' && row.summary && <>
                <p>{t('usage', { used: number.format(row.summary.pages.length), remaining: number.format(row.pageTo - row.pageFrom + 1 - row.summary.pages.length) })}</p>
                <p>{row.summary.amount === null ? t('result.amountTooLarge') : t('collected', { amount: formatTaka(row.summary.amount, lang) })}</p>
              </>}
              {row.returnNote && <p>{row.returnNote}</p>}
              {row.summary?.transactions.map(({ id, receiptId, page, amount, type, reversed }) => {
                const label = t('pageTransaction', { page: number.format(page), type: types(type), amount: formatTaka(amount, lang) });
                return <p key={id}>
                  {receiptId ? <Link href={`/t/${slug}/receipts/${receiptId}`} className="inline-flex min-h-11 items-center text-brand underline">{label}</Link> : label}
                  {reversed && <span> · {types('reversal')}</span>}
                </p>;
              })}
            </li>)}
          </ol>
        )}
      </section>
    </main>
  );
}
