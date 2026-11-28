import { getTranslations } from 'next-intl/server';
import { SkeletonLine, SkeletonList } from '@/components/ui/states';

export default async function DonorPortalLoading() {
  const t = await getTranslations('ui');
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5 sm:px-6 sm:py-6">
      <SkeletonLine className="h-28 w-full rounded-2xl" />
      <SkeletonList count={4} label={t('loading')} />
    </main>
  );
}
