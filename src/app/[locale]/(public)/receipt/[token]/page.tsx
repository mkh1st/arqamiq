import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { ReceiptView } from '@/components/receipt/receipt-view';
import { getAuth } from '@/server/auth/auth';
import { getPublicReceiptByToken } from '@/server/ledger/receipts';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

async function resolveOrigin(): Promise<string> {
  const hdrs = await headers();
  const host = hdrs.get('x-forwarded-host') ?? hdrs.get('host');
  if (!host) return '';
  const proto = hdrs.get('x-forwarded-proto') ?? (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export default async function PublicReceiptPage({
  params,
}: {
  params: Promise<{ locale: string; token: string }>;
}) {
  const { locale, token } = await params;
  const lang = locale === 'en' ? 'en' : 'bn';
  const receipt = await getPublicReceiptByToken(getAuth().db, token);
  if (!receipt) notFound();

  const origin = await resolveOrigin();
  const shareUrl = `${origin}/${lang}/receipt/${receipt.shareToken}`;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 p-4 sm:p-6">
      <ReceiptView receipt={receipt} locale={lang} shareUrl={shareUrl} />
    </main>
  );
}
