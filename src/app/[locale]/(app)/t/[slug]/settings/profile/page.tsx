import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { InstitutionForm } from '@/components/institution/institution-form';
import { SettingsNav } from '@/components/settings/settings-nav';
import { getAuth } from '@/server/auth/auth';
import { getCtx, tenantDb } from '@/server/auth/ctx';
import { listInstitutionLogos, profileVersion } from '@/server/tenants/profile';
import { getSignedAttachmentUrl } from '@/server/uploads/service';

export default async function InstitutionProfilePage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const { slug } = await params;
  const ctx = await getCtx(slug);
  if (ctx.role !== 'inst_admin') notFound();

  const deps = getAuth();
  const [profile, attachments, t, format, search] = await Promise.all([
    tenantDb(ctx).institutionProfile(), listInstitutionLogos(ctx, deps),
    getTranslations('institution.profile'), getFormatter(), searchParams,
  ]);
  const { logoKey, ...fields } = profile;
  const version = profileVersion(profile);
  const currentLogo = attachments.find((item) => item.r2Key === logoKey);
  const preview = currentLogo
    ? await getSignedAttachmentUrl(ctx, deps, process.env, { attachmentId: currentLogo.id })
    : null;
  const logos = attachments.filter((item) => item.r2Key !== logoKey)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((item) => ({
      id: item.id,
      label: t('imageOption', {
        time: format.dateTime(item.createdAt, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' }),
        reference: item.id.slice(-6),
      }),
    }));

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
      <SettingsNav slug={profile.slug} />
      <section className="w-full max-w-xl">
        {preview?.ok && (
          <a href={preview.data.url} target="_blank" rel="noopener noreferrer" className="mb-3 inline-flex min-h-11 items-center text-sm text-brand underline underline-offset-4">
            {t('viewLogo')}
          </a>
        )}
        <InstitutionForm key={version} defaultMobile={profile.mobile} profile={{
          ...fields, logos, hasLogo: Boolean(logoKey), version,
          writable: ctx.writable, saved: search.saved === '1',
        }} />
      </section>
    </main>
  );
}
