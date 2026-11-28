'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';
import { respondToFeedbackAction } from '@/server/admin/feedback-actions';
import { submitFeedbackAction, voteForFeedbackAction } from '@/server/feedback/actions';
import { feedbackStatuses, feedbackTypes, type FeedbackResult } from '@/server/feedback/result';

const field = 'w-full min-h-12 rounded-lg border border-slate-400 bg-white px-3 py-2 text-base text-slate-900 disabled:opacity-60';
const button = 'min-h-12 rounded-lg bg-brand px-4 py-2 text-base font-semibold text-white disabled:opacity-60';

function FormStatus({ result, success }: { result: FeedbackResult; success?: 'submitted' | 'saved' }) {
  const t = useTranslations('feedback');
  if (!result) return null;
  if (!result.ok) return <p role="alert" className="text-sm text-red-700">{t(`error.${result.code}`)}</p>;
  if (success) return <p role="status" className="text-sm text-emerald-800">{t(success)}</p>;
  return null;
}

export function SubmitFeedbackForm({ slug }: { slug: string }) {
  const t = useTranslations('feedback');
  const [type, setType] = useState('feature');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [rating, setRating] = useState('');
  const [result, submit, pending] = useActionState(async (previous: FeedbackResult, form: FormData) => {
    const next = await submitFeedbackAction(slug, previous, form);
    if (next?.ok) {
      setTitle('');
      setBody('');
      setRating('');
    }
    return next;
  }, null);
  return (
    <form action={submit} className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="mb-4 text-lg font-semibold">{t('new')}</h2>
      <fieldset disabled={pending} className="grid min-w-0 gap-3">
        <label className="grid gap-1 font-medium">{t('typeLabel')}
          <select name="type" className={field} value={type} onChange={(e) => setType(e.target.value)}>
            {feedbackTypes.map((value) => <option key={value} value={value}>{t(`type.${value}`)}</option>)}
          </select>
        </label>
        {type === 'review' && (
          <label className="grid gap-1 font-medium">{t('ratingLabel')}
            <select name="rating" className={field} required value={rating} onChange={(e) => setRating(e.target.value)}>
              <option value="">{t('pickRating')}</option>
              {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{t('rating', { value })}</option>)}
            </select>
          </label>
        )}
        <label className="grid gap-1 font-medium">{t('subject')}
          <input name="title" className={field} maxLength={120} required value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="grid gap-1 font-medium">{t('details')}
          <textarea name="body" className={field} maxLength={2000} required rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <button className={button}>{t('submit')}</button>
      </fieldset>
      <FormStatus result={result} success="submitted" />
    </form>
  );
}

export function VoteFeedbackForm({ slug, id, voted }: { slug: string; id: string; voted: boolean }) {
  const t = useTranslations('feedback');
  const [result, submit, pending] = useActionState(voteForFeedbackAction.bind(null, slug, id), null);
  return (
    <form action={submit}>
      <button className={button} disabled={pending || voted || result?.ok}>{t(voted || result?.ok ? 'voted' : 'vote')}</button>
      <FormStatus result={result} />
    </form>
  );
}

export function FeedbackResponseForm({ id, initialStatus, initialReply }: {
  id: string;
  initialStatus: typeof feedbackStatuses[number];
  initialReply: string | null;
}) {
  const t = useTranslations('feedback');
  const [status, setStatus] = useState<string>(initialStatus);
  const [reply, setReply] = useState(initialReply ?? '');
  const [result, submit, pending] = useActionState(respondToFeedbackAction.bind(null, id), null);
  return (
    <form action={submit} className="mt-4 border-t border-slate-200 pt-4">
      <fieldset disabled={pending} className="grid min-w-0 gap-3">
        <label className="grid gap-1 font-medium">{t('statusLabel')}
          <select name="status" className={field} value={status} onChange={(e) => setStatus(e.target.value)}>
            {feedbackStatuses.map((value) => <option key={value} value={value}>{t(`status.${value}`)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 font-medium">{t('reply')}
          <textarea name="reply" className={field} maxLength={2000} rows={2} value={reply} onChange={(e) => setReply(e.target.value)} />
        </label>
        <button className={button}>{t('save')}</button>
      </fieldset>
      <FormStatus result={result} success="saved" />
    </form>
  );
}
