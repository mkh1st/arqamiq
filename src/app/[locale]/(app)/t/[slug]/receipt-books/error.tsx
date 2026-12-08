'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

export default function ReceiptBooksError({ reset }: { reset: () => void }) {
  const t = useTranslations('receiptBooks');
  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 p-4 sm:p-6">
      <p role="alert">{t('loadFailed')}</p>
      <Button onClick={reset}>{t('retry')}</Button>
    </main>
  );
}
