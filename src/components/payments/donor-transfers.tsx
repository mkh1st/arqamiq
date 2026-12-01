'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { loadDonorTransferData } from '@/db/repo';
import { displayName } from '@/lib/display-name';
import { formatTaka, type Locale } from '@/lib/money';
import { reportDonorTransferAction } from '@/server/donors/portal-actions';
import type { listPendingDonorPaymentReports } from '@/server/payments/donor-reports';
import type { PaymentsWorkspaceDto } from '@/server/payments/reconcile';
import { reviewDonorTransferAction } from '@/server/payments/reconcile-actions';

const SELECT = 'min-h-11 w-full rounded-md border border-slate-300 bg-white px-2';

export function DonorTransferForm({ data, locale }: {
  data: Awaited<ReturnType<typeof loadDonorTransferData>>;
  locale: Locale;
}) {
  const t = useTranslations('donorTransfers');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<boolean>();
  const [accountId, setAccountId] = useState('');
  const account = data.accounts.find((option) => option.id === accountId);
  if (data.accounts.length === 0 && data.reports.length === 0) return null;
  return (
    <section data-testid="donor-transfer" className="flex flex-col gap-3 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">{t('title')}</h2>
      {data.accounts.length > 0 && (
        <form className="flex flex-col gap-3" onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          startTransition(async () => {
            const ok = await reportDonorTransferAction(fields);
            setResult(ok);
            if (ok) {
              form.reset();
              setAccountId('');
              router.refresh();
            }
          });
        }}>
          <p className="text-sm text-slate-600">{t('instructions')}</p>
          <label className="grid gap-1 text-sm">
            {t('account')}
            <select required className={SELECT} name="paymentMethodId" value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">{t('choose')}</option>
              {data.accounts.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          {account && <p className="break-all font-mono" data-testid="donor-transfer-account">{account.accountNumber}</p>}
          <label className="grid gap-1 text-sm">{t('amount')}<Input name="amount" inputMode="decimal" maxLength={30} required /></label>
          <label className="grid gap-1 text-sm">{t('reference')}<Input name="reference" maxLength={120} required /></label>
          <label className="grid gap-1 text-sm">{t('note')}<Input name="note" maxLength={500} /></label>
          <Button type="submit" disabled={pending}>{t('submit')}</Button>
          {result !== undefined && <p role="status">{t(result ? 'submitted' : 'submitError')}</p>}
        </form>
      )}
      {data.reports.length > 0 && (
        <ul className="divide-y" aria-label={t('history')}>
          {data.reports.map((report) => (
            <li key={report.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
              <span className="break-all">{report.reference} · {formatTaka(report.amount, locale)}</span>
              <span>{t(report.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type PendingReport = Awaited<ReturnType<typeof listPendingDonorPaymentReports>>[number];
type Workspace = Pick<PaymentsWorkspaceDto, 'slug' | 'locale' | 'funds' | 'heads' | 'subtypes' | 'today' | 'minDate' | 'canReconcile'>;

export function DonorTransferReview({ reports, workspace }: { reports: PendingReport[]; workspace: Workspace }) {
  const t = useTranslations('donorTransfers');
  if (reports.length === 0) return null;
  return (
    <section className="grid gap-3" data-testid="donor-transfer-review">
      <h2 className="font-semibold">{t('reviewTitle')}</h2>
      {reports.map((report) => <ReviewForm key={report.id} report={report} workspace={workspace} />)}
    </section>
  );
}

function ReviewForm({ report, workspace }: { report: PendingReport; workspace: Workspace }) {
  const t = useTranslations('donorTransfers');
  const errors = useTranslations('errors.ledger');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [fundId, setFundId] = useState('');
  const [headId, setHeadId] = useState('');
  const { slug, locale, funds, heads, subtypes, today, minDate, canReconcile } = workspace;

  const review = (input: unknown) => startTransition(async () => {
    const result = await reviewDonorTransferAction(slug, input);
    if (result.ok) router.refresh();
    else setError(errors(result.code));
  });

  return (
    <article className="grid gap-2 rounded-xl border bg-white p-4">
      <p className="font-medium">{report.donorName} · {formatTaka(report.amount, locale)}</p>
      <p className="break-all text-sm">{report.methodLabel} · {report.reference}</p>
      {report.note && <p className="break-words text-sm text-slate-600">{report.note}</p>}
      {canReconcile && (
        <form className="grid gap-2" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          review({ id: report.id, decision: 'accept', fundId, headId, subtypeId: fields.get('subtypeId') || null, entryDate: fields.get('entryDate'), verified: fields.has('verified') });
        }}>
          <label className="grid gap-1 text-sm">{t('fund')}
            <select required className={SELECT} value={fundId} onChange={(event) => { setFundId(event.target.value); setHeadId(''); }}>
              <option value="">{t('choose')}</option>
              {funds.map((fund) => <option key={fund.id} value={fund.id}>{displayName(fund, locale)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t('head')}
            <select required className={SELECT} value={headId} disabled={!fundId} onChange={(event) => setHeadId(event.target.value)}>
              <option value="">{t('choose')}</option>
              {heads.filter((head) => head.scope === 'global' || head.allowedFundIds.includes(fundId))
                .map((head) => <option key={head.id} value={head.id}>{displayName(head, locale)}</option>)}
            </select>
          </label>
          {subtypes.some((subtype) => subtype.headId === headId) && (
            <label className="grid gap-1 text-sm">{t('subtype')}
              <select key={headId} className={SELECT} name="subtypeId" defaultValue="">
                <option value="">{t('choose')}</option>
                {subtypes.filter((subtype) => subtype.headId === headId)
                  .map((subtype) => <option key={subtype.id} value={subtype.id}>{displayName(subtype, locale)}</option>)}
              </select>
            </label>
          )}
          <label className="grid gap-1 text-sm">{t('date')}<Input type="date" name="entryDate" required min={minDate} max={today} defaultValue={today} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="verified" required />{t('verified')}</label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending} type="submit">{t('accept')}</Button>
            <Button disabled={pending} type="button" variant="outline" onClick={() => review({ id: report.id, decision: 'reject' })}>{t('reject')}</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    </article>
  );
}
