import { eq } from 'drizzle-orm';
import { tenants, tenantSlugAliases } from '../schema';
import type { Db } from '../write';
import { TenantError } from './types';

const profileFields = {
  slug: tenants.slug,
  name: tenants.name,
  nameBn: tenants.nameBn,
  mobile: tenants.mobile,
  address: tenants.address,
  logoKey: tenants.logoKey,
};

export type InstitutionProfile = Pick<typeof tenants.$inferSelect, keyof typeof profileFields>;

export async function findSlugOwner(d: Db, slug: string): Promise<string | null> {
  const [tenant] = await d.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
  if (tenant) return tenant.id;
  const [alias] = await d.select({ id: tenantSlugAliases.tenantId }).from(tenantSlugAliases).where(eq(tenantSlugAliases.slug, slug));
  return alias?.id ?? null;
}

export async function readProfile(d: Db, tenantId: string): Promise<InstitutionProfile> {
  const [row] = await d.select(profileFields).from(tenants).where(eq(tenants.id, tenantId));
  if (!row) throw new TenantError('NOT_FOUND');
  return row;
}

export async function readPublishedLogo(d: Db, slug: string) {
  const [row] = await d.select({ tenantId: tenants.id, key: tenants.logoKey })
    .from(tenants).where(eq(tenants.slug, slug)).limit(1);
  return row ?? null;
}

export async function writeProfile(d: Db, tenantId: string, profile: InstitutionProfile, previousSlug: string): Promise<boolean> {
  if (profile.slug !== previousSlug) {
    const owner = await findSlugOwner(d, profile.slug);
    if (owner && owner !== tenantId) return false;
    await d.insert(tenantSlugAliases).values({ slug: previousSlug, tenantId }).onConflictDoNothing();
  }
  await d.update(tenants).set({ ...profile, updatedAt: new Date() }).where(eq(tenants.id, tenantId));
  return true;
}
