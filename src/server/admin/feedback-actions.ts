'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { updatePlatformFeedback } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { AuthzError } from '@/server/auth/rbac';
import type { FeedbackResult } from '@/server/feedback/result';
import { respondToFeedbackSchema } from '@/server/feedback/schemas';
import { requireSuperAdmin } from './auth';

export async function respondToFeedbackAction(id: string, _previous: FeedbackResult, form: FormData): Promise<FeedbackResult> {
  try {
    const admin = await requireSuperAdmin();
    const parsed = respondToFeedbackSchema.safeParse({ id, status: form.get('status'), reply: form.get('reply') });
    if (!parsed.success) return { ok: false, code: 'INVALID' };
    const { status, reply } = parsed.data;
    const result = await updatePlatformFeedback(getAuth(), admin.id, parsed.data.id, status, reply || null);
    if (result !== 'OK') return { ok: false, code: result };
    revalidatePath('/[locale]/admin/feedback', 'page');
    revalidatePath('/[locale]/t/[slug]/feedback', 'page');
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof AuthzError) return { ok: false, code: error.code };
    console.error({ action: 'feedback.respond', id });
    return { ok: false, code: 'FAILED' };
  }
}
