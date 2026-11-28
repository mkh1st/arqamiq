import { cache } from 'react';
import { parseCookies } from 'better-auth/cookies';
import { headers } from 'next/headers';
import { resolveCtx, type Ctx } from '@/db/repo';
import { getAuth } from './auth';
import { accessCookie, readAccess } from './impersonation-store';
import { applyImpersonation } from './impersonation-scope';
import type { PublicUser } from './service';

async function accessFromHeaders(requestHeaders: Headers) {
  const id = parseCookies(requestHeaders.get('cookie') ?? '').get(accessCookie);
  return id ? { access: await readAccess(getAuth(), requestHeaders, id) } : null;
}

export const currentAccess = cache(async () => accessFromHeaders(await headers()));

export async function resolveRequestCtx(user: PublicUser, slug: string, requestHeaders?: Headers): Promise<Ctx | null> {
  const { db } = getAuth();
  const state = await (requestHeaders ? accessFromHeaders(requestHeaders) : currentAccess());
  if (!state) return resolveCtx(db, user, slug);
  const match = state.access;
  if (!match || match.target.mustChangePassword || match.actor.id !== user.id) return null;
  const tenant = await resolveCtx(db, match.target, slug);
  return tenant ? applyImpersonation(tenant, match.actor, { ...match.access, originalSessionId: match.originalSessionId }) : null;
}
