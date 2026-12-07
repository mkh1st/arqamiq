import { getMessages, getTranslations } from 'next-intl/server';
import { EntryForm } from '@/components/entry/entry-form';
import { ENTRY_LABEL_KEYS, QUICK_AMOUNTS, type EntryFormLabels } from '@/components/entry/entry-form-labels';
import { UPLOAD_ERROR_CODES, type UploadErrorCode } from '@/components/upload/upload-client';
import { formatTaka } from '@/lib/money';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { LEDGER_ERROR_CODES } from '@/server/ledger/error-codes';
import { getEntryFormOptions } from '@/server/reports/entry-options';

export default async function TenantEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; slug: string }>;
  searchParams?: Promise<{ mode?: string }>;
}) {
  const [{ locale, slug }, query] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<{ mode?: string }>({}),
  ]);
  const ctx = await getCtx(slug);
  const lang = locale === 'en' ? 'en' : 'bn';
  const { db, client } = getAuth();
  const [t, tUi, tLedger, tUploads, messages, options] = await Promise.all([
    getTranslations('entry'),
    getTranslations('ui'),
    getTranslations('errors.ledger'),
    getTranslations('uploads'),
    getMessages(),
    getEntryFormOptions(ctx, { db, client }, lang),
  ]);
  const ledgerErrors = Object.fromEntries(LEDGER_ERROR_CODES.map((code) => [code, tLedger(code)])) as EntryFormLabels['ledgerErrors'];
  const uploadErrors = Object.fromEntries(
    UPLOAD_ERROR_CODES.map((code) => [code, tUploads(`errors.${code}`)]),
  ) as Record<UploadErrorCode, string>;
  const labels: EntryFormLabels = {
    text: Object.fromEntries(ENTRY_LABEL_KEYS.map((key) => [key, t(key)])) as EntryFormLabels['text'],
    ledgerErrors,
    fundLabel: tUi('fundLabel'),
    restrictedLabel: tUi('restricted'),
    modeLabel: tUi('modeLabel'),
    moneyLabel: tUi('modes.money'),
    goodsLabel: tUi('modes.goods'),
    loading: tUi('loading'),
    voucherThreshold: t('voucherRequiredHint', { threshold: formatTaka(options.voucherRequiredAbove, lang) }),
    quickAmounts: QUICK_AMOUNTS.map((amount) => ({
      amount,
      label: formatTaka(amount * 100, lang).replace(/\.00$|\.০০$/, ''),
    })),
    uploads: {
      pickLabel: tUploads('pickLabel'),
      takePhoto: tUploads('takePhoto'),
      cameraHint: tUploads('cameraHint'),
      compressing: tUploads('compressing'),
      uploading: tUploads('uploading'),
      remove: tUploads('remove'),
      tooManyFiles: tUploads('errors.TOO_MANY_FILES', { max: 1 }),
      errors: uploadErrors,
    },
    optionalMessages: {
      entry: messages.entry ?? {},
      ui: messages.ui ?? {},
      receipt: messages.receipt ?? {},
      uploads: messages.uploads ?? {},
      donors: messages.donors ?? {},
      errors: { ledger: ledgerErrors },
    },
  };
  const initialMode = query.mode === 'goods' ? 'goods' : 'money';

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-5 p-4 sm:p-6">
      <h1 data-testid="entry-page-title" className="text-xl font-semibold text-slate-900">
        {t('title')}
      </h1>
      <EntryForm options={options} labels={labels} initialMode={initialMode} />
    </main>
  );
}
