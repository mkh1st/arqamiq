'use client';

import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import type {
  FundSettingsDto,
  HeadSettingsDto,
  MasterDataDto,
  PaymentMethodSettingsDto,
  SettingsErrorCode,
} from '@/server/settings/service';
import { FundsTab } from './funds-tab';
import { HeadsTab } from './heads-tab';
import { PaymentMethodsTab } from './payment-methods-tab';
import { resolveSettingsErrorMessage } from './settings-helpers';

type TabKey = 'funds' | 'heads' | 'paymentMethods';

export interface StatusBanner {
  kind: 'success' | 'error';
  text: string;
}

export function SettingsView({
  slug,
  locale,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  initialData: MasterDataDto;
}) {
  const t = useTranslations('settings');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<TabKey>('funds');
  const [funds, setFunds] = useState<FundSettingsDto[]>(initialData.funds);
  const [heads, setHeads] = useState<HeadSettingsDto[]>(initialData.heads);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodSettingsDto[]>(initialData.paymentMethods);
  const [banner, setBanner] = useState<StatusBanner | null>(null);

  const notifySuccess = (text: string) => {
    setBanner({ kind: 'success', text });
    router.refresh();
  };

  const formatErr = (code: SettingsErrorCode) =>
    resolveSettingsErrorMessage(
      code,
      (k) => t(`errors.${k}`),
      (k) => tLedgerErr(k),
    );

  const notifyError = (code: SettingsErrorCode) => {
    setBanner({ kind: 'error', text: formatErr(code) });
  };

  const tabs: { key: TabKey; label: string }[] = [
    { key: 'funds', label: t('tabs.funds') },
    { key: 'heads', label: t('tabs.heads') },
    { key: 'paymentMethods', label: t('tabs.paymentMethods') },
  ];

  return (
    <div className="flex flex-col gap-4">
      {!initialData.writable && (
        <div
          role="status"
          data-testid="settings-readonly-notice"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <span>{t('readOnlyNotice')}</span>
        </div>
      )}

      <div
        role="tablist"
        aria-label={t('title')}
        className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1"
      >
        {tabs.map((tab) => {
          const selected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`settings-tab-${tab.key}`}
              onClick={() => {
                setActiveTab(tab.key);
                setBanner(null);
              }}
              className={cn(
                'min-h-11 rounded-lg px-2 py-2 text-center text-xs font-medium transition-colors sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                selected ? 'bg-white font-semibold text-brand shadow-xs' : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div aria-live="polite">
        {banner && (
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            data-testid="settings-status-banner"
            className={cn(
              'flex items-start gap-2.5 rounded-xl border p-3.5 text-sm',
              banner.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900',
            )}
          >
            {banner.kind === 'error' ? (
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-expense" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-income" />
            )}
            <span>{banner.text}</span>
          </div>
        )}
      </div>

      {activeTab === 'funds' && (
        <FundsTab
          slug={slug}
          locale={locale}
          writable={initialData.writable}
          funds={funds}
          setFunds={setFunds}
          formatErr={formatErr}
          onSuccess={notifySuccess}
          onError={notifyError}
        />
      )}

      {activeTab === 'heads' && (
        <HeadsTab
          slug={slug}
          locale={locale}
          writable={initialData.writable}
          funds={funds}
          heads={heads}
          setHeads={setHeads}
          formatErr={formatErr}
          onSuccess={notifySuccess}
          onError={notifyError}
        />
      )}

      {activeTab === 'paymentMethods' && (
        <PaymentMethodsTab
          slug={slug}
          writable={initialData.writable}
          paymentMethods={paymentMethods}
          setPaymentMethods={setPaymentMethods}
          formatErr={formatErr}
          onSuccess={notifySuccess}
          onError={notifyError}
        />
      )}
    </div>
  );
}
