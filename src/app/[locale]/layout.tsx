import type { Metadata, Viewport } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { PwaManager } from '@/components/pwa/pwa-manager';
import { routing } from '@/i18n/routing';
import { hindBengali, hindLatin } from '../fonts';

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#134e35' };

function resolveMetadataBase(): URL {
  const raw = process.env.BETTER_AUTH_URL?.trim();
  if (raw) {
    try {
      return new URL(raw);
    } catch {
      // ignore invalid env URL
    }
  }
  return new URL('https://arqamiq.vercel.app');
}

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  const title = t('title');
  const description = t('description');
  return {
    metadataBase: resolveMetadataBase(),
    title,
    description,
    openGraph: {
      title,
      description,
      siteName: 'ArqamiQ',
      type: 'website',
      images: [{ url: '/icons/icon-512.png', width: 512, height: 512, alt: 'ArqamiQ' }],
    },
    twitter: {
      card: 'summary',
      title,
      description,
      images: ['/icons/icon-512.png'],
    },
  };
}

export default async function LocaleLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  // Render per request: the CSP nonce (src/proxy.ts) is different every time, and a prerendered page
  // cannot carry it. Pages here are small and mostly authenticated tenant data anyway.
  await connection();
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();

  const t = await getTranslations({ locale, namespace: 'pwa' });
  return (
    <html lang={locale} className={`${hindBengali.variable} ${hindLatin.variable}`}>
      <body className="bg-white text-slate-900 antialiased">
        {children}
        <PwaManager labels={{ title: t('installTitle'), description: t('installDesc'), install: t('installButton'), dismiss: t('dismiss') }} />
      </body>
    </html>
  );
}
