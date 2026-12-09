import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { InstitutionForm } from '@/components/institution/institution-form';
import { SettingsNav } from '@/components/settings/settings-nav';
import { getCtx, tenantDb } from '@/server/auth/ctx';
import { settingsNavVisibility } from '@/server/settings/nav-visibility';
import { profileVersion } from '@/server/tenants/profile';
import { InstitutionLogoUpload } from '@/components/institution/institution-logo-upload';

export default async function InstitutionProfilePage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const { slug } = await params;
  const ctx = await getCtx(slug);
  if (ctx.role !== 'inst_admin') notFound();

  const [profile, t, search] = await Promise.all([
    tenantDb(ctx).institutionProfile(), getTranslations('institution.profile'), searchParams,
  ]);
  const { logoKey, ...fields } = profile;
  const version = profileVersion(profile);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
      <SettingsNav slug={profile.slug} visible={settingsNavVisibility(ctx)} />
      <section className="w-full max-w-xl">
        <InstitutionLogoUpload slug={profile.slug} hasLogo={Boolean(logoKey)} writable={ctx.writable} />
        <InstitutionForm key={version} defaultMobile={profile.mobile} profile={{
          ...fields, version,
          writable: ctx.writable, saved: search.saved === '1',
        }} />
      </section>
    </main>
  );
}
