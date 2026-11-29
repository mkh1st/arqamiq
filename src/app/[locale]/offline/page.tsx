import { NextIntlClientProvider } from 'next-intl';
import { WifiOff } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { OfflineRetryButton } from '@/components/pwa/offline-retry-button';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';

export default async function OfflinePage() {
  const t = await getTranslations('offline');

  return (
    <NextIntlClientProvider>
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-8">
        <section
          aria-labelledby="localized-offline-title"
          className="flex flex-col items-center rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs"
        >
          <span className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand-soft text-brand">
            <WifiOff aria-hidden="true" className="size-7" />
          </span>
          <h1 id="localized-offline-title" className="text-2xl font-semibold text-slate-900">
            {t('title')}
          </h1>
          <p className="mt-2 text-base leading-relaxed text-slate-600">{t('subtitle')}</p>
          <div className="mt-6 flex w-full flex-col gap-2.5">
            <OfflineRetryButton label={t('retry')} />
            <Button asChild variant="outline" size="lg" className="min-h-12 w-full text-base">
              <Link href="/">{t('home')}</Link>
            </Button>
          </div>
        </section>
      </main>
    </NextIntlClientProvider>
  );
}
