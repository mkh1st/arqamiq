import { NextIntlClientProvider } from 'next-intl';
import type { Metadata } from 'next';
import { DonorPortalHeader } from '@/components/donors/donor-portal-header';
import { displayName } from '@/lib/display-name';
import { getCurrentDonorSession } from '@/server/donors/portal-session';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function DonorPortalLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const lang = locale === 'en' ? 'en' : 'bn';
  const session = await getCurrentDonorSession();

  return (
    <NextIntlClientProvider>
      <div className="min-h-dvh bg-slate-50">
        <DonorPortalHeader
          institutionLabel={session ? displayName(session.tenant, lang) : null}
          donorCode={session ? session.donor.donorCode : null}
          isAuthenticated={Boolean(session)}
        />
        {children}
      </div>
    </NextIntlClientProvider>
  );
}
