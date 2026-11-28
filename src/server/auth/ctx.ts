import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { notFound, redirect as redirectPath } from 'next/navigation';
import { redirect } from '@/i18n/navigation';
import { createTenantDb, type Ctx, type TenantDb } from '@/db/repo';
import { getAuth } from './auth';
import { currentUser } from './session';
import { resolveRequestCtx } from './request-scope';

/**
 * The request context for /t/<slug>/... pages and actions. Call it FIRST in every tenant page, layout,
 * Server Action and Route Handler; never read cookies, sessions or the slug yourself.
 *
 *  - not signed in            -> redirect to the login page
 *  - signed in, not a member  -> 404 (never 403: the answer must not reveal whether the tenant exists)
 *  - misconfigured server     -> treated as not signed in (fail closed)
 */
export async function getCtx(slug: string): Promise<Ctx> {
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale: await getLocale() });
  if (user!.mustChangePassword) redirect({ href: '/change-password', locale: await getLocale() });
  const ctx = await resolveRequestCtx(user!, slug);
  if (!ctx) notFound();
  if (ctx.tenant.slug !== slug) {
    const target = (await headers()).get('x-aq-tenant-url') ?? '';
    const match = /^\/(bn|en)\/t\/([a-z0-9-]+)([/?][^\\]*)?$/.exec(target);
    if (match?.[2] === slug) redirectPath(`/${match[1]}/t/${ctx.tenant.slug}${match[3] ?? ''}`);
  }
  return ctx;
}

/** The tenant-scoped repository for this request. All tenant data goes through it. */
export function tenantDb(ctx: Ctx): TenantDb {
  const { db, client } = getAuth();
  return createTenantDb(ctx, { db, client });
}
