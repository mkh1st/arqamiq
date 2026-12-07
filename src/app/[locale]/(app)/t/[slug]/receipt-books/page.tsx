import { eq } from 'drizzle-orm';
import { getTranslations } from 'next-intl/server';
import { ReceiptBookForm } from '@/components/receipt/receipt-book-form';
import { createTenantDb, tables } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { requireRole } from '@/server/auth/rbac';

export default async function ReceiptBooksPage({ params }: { params: Promise<{ slug: string; locale: string }> }) {
  const { slug, locale } = await params;
  const ctx = await getCtx(slug);
  requireRole(ctx, 'collector');
  const admin = ctx.role === 'inst_admin';
  const canEdit = admin && ctx.writable;
  const db = createTenantDb(ctx, getAuth());
  const [books, members, t] = await Promise.all([
    db.select(tables.receiptBooks, admin ? undefined : eq(tables.receiptBooks.membershipId, ctx.membership.id)),
    db.listTenantMembers(),
    getTranslations('receiptBooks'),
  ]);
  books.sort((a, b) => a.status.localeCompare(b.status) || b.createdAt.getTime() - a.createdAt.getTime());
  const memberById = new Map(members.map((member) => [member.membershipId, member.name]));
  const assignerById = new Map(members.map((member) => [member.userId, member.name]));
  const format = new Intl.NumberFormat(locale === 'bn' ? 'bn-BD' : 'en-BD', { useGrouping: false });

  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 p-4 sm:p-6">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      {canEdit && <ReceiptBookForm slug={ctx.tenant.slug} members={members.filter((member) => member.status === 'active')
        .map(({ membershipId, name, mobile }) => ({ membershipId, name, mobile }))} />}
      {books.length === 0 ? <p className="text-sm text-slate-600">{t('empty')}</p> : (
        <ul className="divide-y rounded-xl border bg-white">
          {books.map((book) => (
            <li key={book.id} data-testid="receipt-book-row" className="flex flex-wrap items-start justify-between gap-3 p-3">
              <div className="min-w-0 space-y-1">
                <p className="break-words font-semibold">
                  {book.bookNumber} <span className="text-sm font-normal text-slate-600">
                    {t('pageRange', { from: format.format(book.pageFrom), to: format.format(book.pageTo) })}
                  </span>
                </p>
                <p className="text-sm text-slate-600">{t('receiver')}: {memberById.get(book.membershipId) ?? '—'}</p>
                <p className="text-sm text-slate-600">{t('assignedBy')}: {assignerById.get(book.assignedBy) ?? '—'}</p>
              </div>
              <div className="grid justify-items-start gap-2">
                <p className="text-sm font-medium" data-testid="receipt-book-status">{t(book.status)}</p>
                {canEdit && book.status === 'current' && <ReceiptBookForm slug={ctx.tenant.slug} returnId={book.id} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
