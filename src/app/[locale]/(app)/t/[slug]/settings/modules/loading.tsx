import { getTranslations } from 'next-intl/server';
import { SkeletonList } from '@/components/ui/states';

export default async function ModulesPartiesSettingsLoading() {
  const t = await getTranslations('ui');
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <div className="h-7 w-48 skeleton-placeholder rounded-md bg-slate-200" />
      <SkeletonList count={4} label={t('loading')} />
    </main>
  );
}
