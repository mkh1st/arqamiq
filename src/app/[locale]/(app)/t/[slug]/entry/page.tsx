import { getTranslations } from 'next-intl/server';
import { EntryForm } from '@/components/entry/entry-form';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { getEntryFormOptions } from '@/server/reports/entry-options';

export default async function TenantEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; slug: string }>;
  searchParams?: Promise<{ mode?: string }>;
}) {
  const [{ locale, slug }, query] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<{ mode?: string }>({}),
  ]);
  const ctx = await getCtx(slug);
  const lang = locale === 'en' ? 'en' : 'bn';
  const t = await getTranslations('entry');
  const { db, client } = getAuth();
  const options = await getEntryFormOptions(ctx, { db, client }, lang);
  const initialMode = query.mode === 'goods' ? 'goods' : 'money';

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-5 p-4 sm:p-6">
      <h1 data-testid="entry-page-title" className="text-xl font-semibold text-slate-900">
        {t('title')}
      </h1>
      <EntryForm options={options} initialMode={initialMode} />
    </main>
  );
}
