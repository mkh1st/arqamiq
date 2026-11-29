import { NextIntlClientProvider } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';

export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations();
  const other = locale === 'bn' ? 'en' : 'bn';

  return (
    <NextIntlClientProvider>
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
        <h1 className="text-2xl font-semibold">{t('common.appName')}</h1>
        <p className="text-slate-600">{t('home.tagline')}</p>
        <Button asChild className="h-12 w-full text-base">
          <Link href="/signup">{t('home.start')}</Link>
        </Button>
        <Button asChild variant="outline" className="h-12 w-full text-base">
          <Link href="/login">{t('home.login')}</Link>
        </Button>
        {/* Each language name is written in that language, so people find theirs without reading the other. */}
        <Link
          href="/"
          locale={other}
          lang={other}
          hrefLang={other}
          className="inline-flex min-h-11 items-center justify-center self-center rounded-lg px-4 text-sm font-medium text-slate-700 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
        >
          {t(`common.language.${other}`)}
        </Link>
      </main>
    </NextIntlClientProvider>
  );
}
