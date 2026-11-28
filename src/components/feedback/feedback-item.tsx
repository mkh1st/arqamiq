import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';

export async function FeedbackItem({ item, institution, children }: {
  item: {
    type: 'review' | 'feature' | 'bug';
    title: string;
    body: string;
    rating: number | null;
    status: 'open' | 'planned' | 'in_progress' | 'done' | 'declined';
    votes: number;
  };
  institution?: string;
  children?: ReactNode;
}) {
  const t = await getTranslations('feedback');
  return (
    <article className="min-w-0 break-words rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {institution && <p>{institution}</p>}
        <p>{t(`type.${item.type}`)}</p>
        <p className="font-semibold text-brand">{t(`status.${item.status}`)}</p>
      </div>
      <h3 className="mt-2 text-lg font-semibold text-slate-900">{item.title}</h3>
      <p className="mt-1 whitespace-pre-wrap text-slate-800">{item.body}</p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {item.rating !== null && <p>{t('rating', { value: item.rating })}</p>}
        <p>{t('votes', { count: item.votes })}</p>
      </div>
      {children}
    </article>
  );
}
