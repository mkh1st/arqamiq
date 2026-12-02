import { AlertTriangle, ArrowLeft, CheckCircle2, ReceiptText, XCircle } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { headers } from 'next/headers';
import { Button } from '@/components/ui/button';
import { Link, redirect } from '@/i18n/navigation';
import { formatTaka } from '@/lib/money';
import { getAuth } from '@/server/auth/auth';
import { getCurrentDonorSession } from '@/server/donors/portal-session';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import { confirmBkashPayment } from '@/server/payments/bkash';
import { getDonorBkashPortalData } from '@/server/payments/donor-bkash';

const KNOWN_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function parseHintStatus(raw: string | undefined): 'success' | 'cancel' | 'failure' | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'success') return 'success';
  if (norm === 'cancel' || norm === 'cancelled') return 'cancel';
  if (norm === 'failure' || norm === 'failed') return 'failure';
  return undefined;
}

export default async function DonorBkashReturnPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ intentId?: string; paymentID?: string; status?: string }>;
}) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  const session = await getCurrentDonorSession();
  if (!session) {
    redirect({ href: '/d/login', locale });
  }

  const activeSession = session!;
  const lang = locale === 'en' ? 'en' : 'bn';
  const [t, tLedgerErr, hdrs] = await Promise.all([
    getTranslations('donorBkash.returnPage'),
    getTranslations('errors.ledger'),
    headers(),
  ]);

  const intentId = typeof query.intentId === 'string' ? query.intentId : undefined;
  const paymentID = typeof query.paymentID === 'string' ? query.paymentID : undefined;
  const hintStatus = parseHintStatus(typeof query.status === 'string' ? query.status : undefined);
  const ipAddress = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() ?? hdrs.get('x-real-ip');

  const { db, client } = getAuth();
  const confirmRes = await confirmBkashPayment(
    { db, client },
    {
      intentId,
      paymentID,
      donorScope: { tenantId: activeSession.tenant.id, donorId: activeSession.donor.id },
      hintStatus,
    },
    { ipAddress, userAgent: hdrs.get('user-agent') },
  );

  let recoveryTrxId: string | null = null;
  let recoveryAmount: number | null = null;
  if (!confirmRes.ok) {
    const portalData = await getDonorBkashPortalData(db, activeSession.tenant.id, activeSession.donor.id);
    const matched = portalData.intents.find(
      (item) =>
        (intentId && item.id === intentId) || (paymentID && item.providerRef === paymentID),
    );
    if (matched?.recoveryPending && matched.providerTxnId) {
      recoveryTrxId = matched.providerTxnId;
      recoveryAmount = matched.amount;
    }
  }

  const state: 'paid' | 'recovery' | 'cancelled' | 'error' = confirmRes.ok
    ? 'paid'
    : recoveryTrxId
      ? 'recovery'
      : hintStatus === 'cancel'
        ? 'cancelled'
        : 'error';

  const errorMessage =
    !confirmRes.ok && KNOWN_ERRORS.has(confirmRes.code)
      ? tLedgerErr(confirmRes.code as LedgerErrorCode)
      : t('failedDesc');

  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-5 px-4 py-6 sm:px-6">
      <section
        data-testid="donor-bkash-return-status"
        data-outcome={state}
        className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        {state === 'paid' && confirmRes.ok && (
          <>
            <div className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 aria-hidden="true" className="size-6 shrink-0" />
              <h1 className="text-lg font-bold">{t('paidTitle')}</h1>
            </div>
            <p className="text-sm text-slate-700">
              {t('paidDesc', { amount: formatTaka(confirmRes.data.intent.amount, lang) })}
            </p>
            {confirmRes.data.receipt && (
              <div className="flex flex-col gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
                <p className="font-semibold tabular-nums">
                  {t('receiptNo', { no: confirmRes.data.receipt.receiptNo })}
                </p>
                {confirmRes.data.intent.providerTxnId && (
                  <p className="text-xs tabular-nums">
                    {t('trxId', { trxId: confirmRes.data.intent.providerTxnId })}
                  </p>
                )}
                <Button asChild variant="outline" className="mt-1 min-h-11 bg-white">
                  <Link
                    href={`/receipt/${confirmRes.data.receipt.shareToken}`}
                    data-testid="donor-bkash-return-receipt"
                  >
                    <ReceiptText aria-hidden="true" className="size-4" />
                    <span>{t('viewReceipt')}</span>
                  </Link>
                </Button>
              </div>
            )}
          </>
        )}

        {state === 'recovery' && recoveryTrxId && (
          <>
            <div className="flex items-center gap-2 text-amber-900">
              <AlertTriangle aria-hidden="true" className="size-6 shrink-0" />
              <h1 className="text-lg font-bold">{t('recoveryTitle')}</h1>
            </div>
            <p className="text-sm text-slate-700">{t('recoveryDesc')}</p>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 tabular-nums">
              {recoveryAmount !== null && (
                <p className="font-semibold">{formatTaka(recoveryAmount, lang)}</p>
              )}
              <p>{t('trxId', { trxId: recoveryTrxId })}</p>
            </div>
          </>
        )}

        {(state === 'cancelled' || state === 'error') && (
          <>
            <div className="flex items-center gap-2 text-rose-800">
              <XCircle aria-hidden="true" className="size-6 shrink-0" />
              <h1 className="text-lg font-bold">
                {state === 'cancelled' ? t('cancelledTitle') : t('failedTitle')}
              </h1>
            </div>
            <p className="text-sm text-slate-700">
              {state === 'cancelled' ? t('cancelledDesc') : errorMessage}
            </p>
          </>
        )}

        <Button asChild className="min-h-12 w-full">
          <Link href="/d" data-testid="donor-bkash-return-back">
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span>{t('backToPortal')}</span>
          </Link>
        </Button>
      </section>
    </main>
  );
}
