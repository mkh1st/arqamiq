import { BottomNav, navCapabilitiesFor } from '@/components/layout/bottom-nav';
import { NavLoadingContent } from '@/components/layout/nav-progress';
import { getCtx } from '@/server/auth/ctx';

export default async function TenantLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const ctx = await getCtx(slug);

  return (
    <div className="mx-auto flex w-full max-w-5xl pb-20 lg:pb-6">
      <BottomNav slug={ctx.tenant.slug} role={ctx.role} capabilities={navCapabilitiesFor(ctx)} modules={ctx.tenant.modules} locale={locale === 'en' ? 'en' : 'bn'} />
      <div className="min-w-0 flex-1"><NavLoadingContent>{children}</NavLoadingContent></div>
    </div>
  );
}
