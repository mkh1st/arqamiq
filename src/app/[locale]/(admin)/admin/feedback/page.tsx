import { notFound, unstable_rethrow } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { FeedbackResponseForm } from '@/components/feedback/feedback-forms';
import { FeedbackItem } from '@/components/feedback/feedback-item';
import { displayName } from '@/lib/display-name';
import { loadAdminFeedback } from '@/server/admin/feedback';
import { AuthzError } from '@/server/auth/rbac';

export default async function AdminFeedbackPage() {
  const items = await loadAdminFeedback().catch((error: unknown) => {
    unstable_rethrow(error);
    if (error instanceof AuthzError) notFound();
    throw error;
  });
  const [t, locale] = await Promise.all([getTranslations('feedback'), getLocale()]);
  return (
    <div className="grid min-w-0 gap-4">
      <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
      <section className="grid gap-3">
        <h2 className="text-lg font-semibold">{t('inbox')}</h2>
        {items.length === 0 && <p className="text-slate-700">{t('empty')}</p>}
        {items.map((item) => (
          <FeedbackItem key={item.id} item={item} institution={displayName(
            { name: item.tenantName, nameBn: item.tenantNameBn }, locale === 'bn' ? 'bn' : 'en',
          )}>
            <FeedbackResponseForm id={item.id} initialStatus={item.status} initialReply={item.adminReply} />
          </FeedbackItem>
        ))}
      </section>
    </div>
  );
}
