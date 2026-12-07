import { redirect } from '@/i18n/navigation';
import { getCtx } from '@/server/auth/ctx';

export default async function TenantUploadsPage({ params }: { params: Promise<{ slug: string; locale: string }> }) {
  const { slug, locale } = await params;
  const ctx = await getCtx(slug);
  redirect({ href: `/t/${ctx.tenant.slug}/transactions`, locale });
}
