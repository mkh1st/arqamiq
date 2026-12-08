import { getTranslations } from 'next-intl/server';
import { SkeletonLine, SkeletonList } from '@/components/ui/states';

export default async function ReceiptBooksLoading() {
  const t = await getTranslations('receiptBooks');
  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 p-4 sm:p-6">
      <SkeletonLine className="h-7 w-40" />
      <SkeletonList count={3} label={t('loading')} />
    </main>
  );
}
