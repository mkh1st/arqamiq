import { DonorPortalView } from '@/components/donors/donor-portal-view';
import { DonorBkashCheckout } from '@/components/payments/donor-bkash-checkout';
import { DonorTransferForm } from '@/components/payments/donor-transfers';
import { loadDonorTransferData } from '@/db/repo';
import { redirect } from '@/i18n/navigation';
import { getAuth } from '@/server/auth/auth';
import { getDonorPortalData } from '@/server/donors/portal';
import { getCurrentDonorSession } from '@/server/donors/portal-session';
import { getDonorBkashPortalData } from '@/server/payments/donor-bkash';

export default async function DonorPortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ year?: string }>;
}) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  const session = await getCurrentDonorSession();
  if (!session) {
    redirect({ href: '/d/login', locale });
  }

  const lang = locale === 'en' ? 'en' : 'bn';
  const parsedYear =
    typeof query.year === 'string' && /^\d{4}$/.test(query.year)
      ? Number(query.year)
      : undefined;

  const { db } = getAuth();
  const [data, transfers, bkashCheckout] = await Promise.all([
    getDonorPortalData({ db }, session!, { year: parsedYear, locale: lang }),
    loadDonorTransferData(db, session!.tenant.id, session!.donor.id),
    getDonorBkashPortalData(db, session!.tenant.id, session!.donor.id),
  ]);

  return (
    <DonorPortalView
      data={data}
      locale={lang}
      bkashCheckout={<DonorBkashCheckout data={bkashCheckout} locale={lang} />}
      transferForm={<DonorTransferForm data={transfers} locale={lang} />}
    />
  );
}
