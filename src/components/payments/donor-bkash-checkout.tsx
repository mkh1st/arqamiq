'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  ReceiptText,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Link } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka, type Locale } from '@/lib/money';
import { cn } from '@/lib/utils';
import { startDonorBkashCheckoutAction } from '@/server/donors/portal-actions';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import type { DonorBkashIntentDto, DonorBkashPortalDataDto } from '@/server/payments/donor-bkash';

const SELECT_CLS =
  'h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand';

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function intentBadgeClass(item: DonorBkashIntentDto): string {
  if (item.recoveryPending) return 'border-amber-300 bg-amber-50 text-amber-950';
  switch (item.status) {
    case 'paid':
    case 'reconciled':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'pending':
    case 'created':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'cancelled':
    case 'failed':
    case 'expired':
      return 'border-slate-300 bg-slate-100 text-slate-700';
  }
}

export function DonorBkashCheckout({
  data,
  locale,
}: {
  data: DonorBkashPortalDataDto;
  locale: Locale;
}) {
  const t = useTranslations('donorBkash');
  const tLedgerErr = useTranslations('errors.ledger');

  const methodIdEl = useId();
  const fundIdEl = useId();
  const headIdEl = useId();
  const subtypeIdEl = useId();
  const amountIdEl = useId();

  const [methodId, setMethodId] = useState<string>(() => data.methods[0]?.id ?? '');
  const resolvedMethodId = useMemo(
    () => (data.methods.some((m) => m.id === methodId) ? methodId : (data.methods[0]?.id ?? '')),
    [data.methods, methodId],
  );

  const [fundId, setFundId] = useState<string>(() => data.funds[0]?.id ?? '');
  const resolvedFundId = useMemo(
    () => (data.funds.some((f) => f.id === fundId) ? fundId : (data.funds[0]?.id ?? '')),
    [data.funds, fundId],
  );

  const availableHeads = useMemo(
    () => data.heads.filter((h) => h.scope === 'global' || h.allowedFundIds.includes(resolvedFundId)),
    [data.heads, resolvedFundId],
  );
  const [headId, setHeadId] = useState<string>(() => availableHeads[0]?.id ?? '');
  const resolvedHeadId = useMemo(
    () => (availableHeads.some((h) => h.id === headId) ? headId : (availableHeads[0]?.id ?? '')),
    [availableHeads, headId],
  );

  const availableSubtypes = useMemo(
    () => data.subtypes.filter((s) => s.headId === resolvedHeadId),
    [data.subtypes, resolvedHeadId],
  );
  const [subtypeId, setSubtypeId] = useState<string>('');
  const resolvedSubtypeId = useMemo(
    () => (subtypeId && availableSubtypes.some((s) => s.id === subtypeId) ? subtypeId : ''),
    [availableSubtypes, subtypeId],
  );

  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (data.methods.length === 0 && data.intents.length === 0) {
    return null;
  }

  const mapErr = (code: string): string =>
    KNOWN_ERRORS.has(code) ? tLedgerErr(code as LedgerErrorCode) : t('submitError');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || !resolvedMethodId || !resolvedFundId || !resolvedHeadId) return;
    setPending(true);
    setErrorMsg(null);

    const res = await startDonorBkashCheckoutAction({
      paymentMethodId: resolvedMethodId,
      fundId: resolvedFundId,
      headId: resolvedHeadId,
      subtypeId: resolvedSubtypeId || null,
      amount,
    });

    if (!res.ok) {
      setPending(false);
      setErrorMsg(mapErr(res.code));
      return;
    }

    window.location.assign(res.data.bkashURL);
  };

  return (
    <section
      aria-labelledby="donor-bkash-heading"
      data-testid="donor-bkash-checkout"
      className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Smartphone aria-hidden="true" className="size-5 text-brand" />
          <h2 id="donor-bkash-heading" className="text-lg font-bold text-slate-900">
            {t('title')}
          </h2>
        </div>
        {data.methods.length > 0 && <p className="text-sm text-slate-600">{t('subtitle')}</p>}
      </div>

      {data.methods.length > 0 && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {errorMsg && (
            <p
              role="alert"
              data-testid="donor-bkash-error"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-800"
            >
              {errorMsg}
            </p>
          )}

          {data.methods.length > 1 ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={methodIdEl} className="text-sm font-medium text-slate-800">
                {t('methodLabel')}
              </label>
              <select
                id={methodIdEl}
                data-testid="donor-bkash-method-select"
                value={resolvedMethodId}
                onChange={(e) => setMethodId(e.target.value)}
                className={SELECT_CLS}
                required
              >
                {data.methods.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.label}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="text-xs font-medium text-slate-600">
              {t('methodSingle', { label: data.methods[0]!.label })}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fundIdEl} className="text-sm font-medium text-slate-800">
                {t('fundLabel')}
              </label>
              <select
                id={fundIdEl}
                data-testid="donor-bkash-fund-select"
                value={resolvedFundId}
                onChange={(e) => {
                  setFundId(e.target.value);
                  setSubtypeId('');
                }}
                className={SELECT_CLS}
                required
              >
                {data.funds.map((fund) => (
                  <option key={fund.id} value={fund.id}>
                    {displayName(fund, locale)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={headIdEl} className="text-sm font-medium text-slate-800">
                {t('headLabel')}
              </label>
              <select
                id={headIdEl}
                data-testid="donor-bkash-head-select"
                value={resolvedHeadId}
                onChange={(e) => {
                  setHeadId(e.target.value);
                  setSubtypeId('');
                }}
                className={SELECT_CLS}
                required
              >
                {availableHeads.map((head) => (
                  <option key={head.id} value={head.id}>
                    {displayName(head, locale)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {availableSubtypes.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={subtypeIdEl} className="text-sm font-medium text-slate-800">
                {t('subtypeLabel')}
              </label>
              <select
                id={subtypeIdEl}
                data-testid="donor-bkash-subtype-select"
                value={resolvedSubtypeId}
                onChange={(e) => setSubtypeId(e.target.value)}
                className={SELECT_CLS}
              >
                <option value="">{t('subtypeOptional')}</option>
                {availableSubtypes.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {displayName(sub, locale)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={amountIdEl} className="text-sm font-medium text-slate-800">
              {t('amountLabel')}
            </label>
            <Input
              id={amountIdEl}
              data-testid="donor-bkash-amount-input"
              name="amount"
              type="text"
              inputMode="decimal"
              maxLength={20}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={t('amountPlaceholder')}
              required
            />
          </div>

          <Button
            type="submit"
            size="lg"
            data-testid="donor-bkash-submit"
            disabled={pending || data.funds.length === 0 || availableHeads.length === 0}
            className="min-h-12 w-full"
          >
            {pending && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            <span>{pending ? t('submitting') : t('submit')}</span>
          </Button>
        </form>
      )}

      {data.intents.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
          <h3 className="text-sm font-semibold text-slate-800">{t('historyTitle')}</h3>
          <ul data-testid="donor-bkash-history" className="flex flex-col gap-2">
            {data.intents.map((item) => {
              const fundLabel = displayName({ name: item.fundName, nameBn: item.fundNameBn }, locale);
              const headLabel = displayName({ name: item.headName, nameBn: item.headNameBn }, locale);
              return (
                <li
                  key={item.id}
                  data-testid={`donor-bkash-intent-${item.id}`}
                  className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-900">
                      {fundLabel} · {headLabel}
                    </span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {formatTaka(item.amount, locale)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                        intentBadgeClass(item),
                      )}
                    >
                      {item.recoveryPending ? (
                        <AlertTriangle aria-hidden="true" className="size-3.5" />
                      ) : item.status === 'paid' || item.status === 'reconciled' ? (
                        <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      ) : item.status === 'pending' || item.status === 'created' ? (
                        <Clock aria-hidden="true" className="size-3.5" />
                      ) : (
                        <XCircle aria-hidden="true" className="size-3.5" />
                      )}
                      <span>
                        {item.recoveryPending ? t('status.recoveryPending') : t(`status.${item.status}`)}
                      </span>
                    </span>

                    {item.receiptNo && item.shareToken && (
                      <Button asChild variant="outline" className="min-h-11">
                        <Link
                          href={`/receipt/${item.shareToken}`}
                          data-testid={`donor-bkash-receipt-${item.id}`}
                        >
                          <ReceiptText aria-hidden="true" className="size-4" />
                          <span>{item.receiptNo}</span>
                        </Link>
                      </Button>
                    )}
                  </div>
                  {item.recoveryPending && item.providerTxnId && (
                    <p className="text-xs text-amber-900 tabular-nums">
                      {t('recoveryHint', { trxId: item.providerTxnId })}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
