import { getTranslations } from 'next-intl/server';
import { SkeletonLine, SkeletonList } from '@/components/ui/states';

export default async function TransactionsLoading() {
  const t = await getTranslations('ui');
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <SkeletonLine className="h-7 w-40" />
      <SkeletonList count={4} label={t('loading')} />
    </main>
  );
}
