import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { SubmitFeedbackForm, VoteFeedbackForm } from '@/components/feedback/feedback-forms';
import { FeedbackItem } from '@/components/feedback/feedback-item';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { can } from '@/server/auth/rbac';
import { listFeedback } from '@/server/feedback/service';

export default async function FeedbackPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCtx(slug);
  if (!can(ctx, 'feedback.submit')) notFound();
  const [t, items] = await Promise.all([getTranslations('feedback'), listFeedback(ctx, getAuth())]);
  return (
    <main className="mx-auto grid w-full max-w-3xl gap-5 p-4 sm:p-6">
      <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
      {ctx.writable && <SubmitFeedbackForm slug={ctx.tenant.slug} />}
      <section className="grid gap-3">
        <h2 className="text-lg font-semibold">{t('institutionItems')}</h2>
        {items.length === 0 && <p className="text-slate-700">{t('empty')}</p>}
        {items.map((item) => (
          <FeedbackItem key={item.id} item={item}>
            {item.adminReply && (
              <div className="mt-3 rounded-lg bg-slate-100 p-3">
                <p className="text-sm font-semibold text-slate-900">{t('platformReply')}</p>
                <p className="whitespace-pre-wrap text-slate-800">{item.adminReply}</p>
              </div>
            )}
            {ctx.writable && (
              <div className="mt-3"><VoteFeedbackForm slug={ctx.tenant.slug} id={item.id} voted={item.voted} /></div>
            )}
          </FeedbackItem>
        ))}
      </section>
    </main>
  );
}
