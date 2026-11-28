import { getTranslations } from 'next-intl/server';
import { SkeletonLine, SkeletonList } from '@/components/ui/states';

export default async function AdminFeedbackLoading() {
  const t = await getTranslations('ui');
  return (
    <div className="grid gap-5">
      <SkeletonLine className="h-7 w-40" />
      <SkeletonList count={3} label={t('loading')} />
    </div>
  );
}
