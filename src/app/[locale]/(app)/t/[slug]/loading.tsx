import { getTranslations } from 'next-intl/server';
import { SkeletonLine, SkeletonList } from '@/components/ui/states';

export default async function DashboardLoading() {
  const t = await getTranslations('ui');
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-col gap-2">
        <SkeletonLine className="h-7 w-48" />
        <SkeletonLine className="h-4 w-32" />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SkeletonLine className="h-20 rounded-xl" />
        <SkeletonLine className="h-20 rounded-xl" />
      </div>
      <SkeletonList count={3} label={t('loading')} />
    </main>
  );
}
