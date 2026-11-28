export const feedbackTypes = ['feature', 'bug', 'review'] as const;
export const feedbackStatuses = ['open', 'planned', 'in_progress', 'done', 'declined'] as const;

export type FeedbackResult = null | { ok: true } | {
  ok: false;
  code: 'INVALID' | 'FORBIDDEN' | 'READ_ONLY' | 'TENANT_SUSPENDED' | 'NOT_FOUND' | 'FAILED';
};
