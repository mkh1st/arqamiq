export type OAuthErrorKey =
  | 'ACCOUNT_NOT_LINKED'
  | 'OAUTH_FORBIDDEN'
  | 'ACCESS_DENIED'
  | 'ALREADY_LINKED_OTHER'
  | 'EMAIL_UNVERIFIED'
  | 'STATE_EXPIRED'
  | 'OAUTH_FAILED';

const OAUTH_ERROR_MAP: Record<string, OAuthErrorKey> = {
  account_not_linked: 'ACCOUNT_NOT_LINKED',
  unable_to_link_account: 'ACCOUNT_NOT_LINKED',
  oauth_forbidden: 'OAUTH_FORBIDDEN',
  access_denied: 'ACCESS_DENIED',
  account_already_linked_to_different_user: 'ALREADY_LINKED_OTHER',
  email_not_verified: 'EMAIL_UNVERIFIED',
  email_not_found: 'EMAIL_UNVERIFIED',
  state_mismatch: 'STATE_EXPIRED',
  state_not_found: 'STATE_EXPIRED',
  invalid_callback_request: 'STATE_EXPIRED',
};

/** Maps Better Auth's OAuth redirect `?error=` value to a closed set of translation keys. */
export function mapOAuthErrorCode(raw?: string | string[]): OAuthErrorKey | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  return OAUTH_ERROR_MAP[normalized] ?? 'OAUTH_FAILED';
}
