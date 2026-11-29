import { getLocale, getTranslations } from 'next-intl/server';

export default async function NotFound() {
  const [t, locale] = await Promise.all([getTranslations('notFound'), getLocale()]);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-slate-600">{t('body')}</p>
      <a href={`/${locale}`} className="inline-flex min-h-11 items-center self-start font-medium underline underline-offset-4">
        {t('home')}
      </a>
    </main>
  );
}
