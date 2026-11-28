'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { ZodError } from 'zod';
import { TenantError } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { AuthzError } from '@/server/auth/rbac';
import { submitFeedback, voteForFeedback } from './service';
import type { FeedbackResult } from './result';

export async function submitFeedbackAction(slug: string, _previous: FeedbackResult, form: FormData): Promise<FeedbackResult> {
  return mutate(slug, (ctx) => submitFeedback(ctx, getAuth(), {
    type: form.get('type'), title: form.get('title'), body: form.get('body'), rating: form.get('rating'),
  }));
}

export async function voteForFeedbackAction(slug: string, id: string): Promise<FeedbackResult> {
  return mutate(slug, (ctx) => voteForFeedback(ctx, getAuth(), id));
}

async function mutate(
  slug: string,
  run: (ctx: Awaited<ReturnType<typeof getCtx>>) => Promise<unknown>,
): Promise<FeedbackResult> {
  try {
    const ctx = await getCtx(slug);
    await run(ctx);
    revalidatePath('/[locale]/t/[slug]/feedback', 'page');
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ZodError) return { ok: false, code: 'INVALID' };
    if (error instanceof AuthzError) return { ok: false, code: error.code };
    if (error instanceof TenantError && error.code === 'NOT_FOUND') return { ok: false, code: 'NOT_FOUND' };
    console.error({ action: 'feedback.tenant', slug });
    return { ok: false, code: 'FAILED' };
  }
}
