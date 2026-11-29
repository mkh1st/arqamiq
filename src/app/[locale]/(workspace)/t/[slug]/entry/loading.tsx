import { getTranslations } from 'next-intl/server';
import { SkeletonLine, SkeletonList } from '@/components/ui/states';

export default async function EntryLoading() {
  const t = await getTranslations('ui');
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-5 p-4 sm:p-6">
      <SkeletonLine className="h-7 w-44" />
      <SkeletonList count={3} label={t('loading')} />
    </main>
  );
}
