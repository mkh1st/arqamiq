import { trimText } from '@/lib/text';
import type { SettingsErrorCode } from '@/server/settings/service';

export const PAYMENT_METHOD_TYPE_LIST = ['cash', 'bank', 'bkash', 'nagad', 'bangla_qr'] as const;
export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,23}$/;

export function validateCodeClient(raw: string): string | null {
  const code = trimText(raw).toUpperCase();
  if (code.length < 2) return 'codeTooShort';
  if (code.length > 24) return 'codeTooLong';
  if (!CODE_PATTERN.test(code)) return 'invalidCode';
  return null;
}

export function validateNameClient(raw: string): string | null {
  const v = trimText(raw);
  if (v.length === 0) return 'required';
  if (v.length > 80) return 'tooLong';
  return null;
}

const SETTINGS_SPECIFIC_CODES = new Set<string>(['DUPLICATE_CODE', 'LAST_ACTIVE_FUND', 'LAST_ACTIVE_PAYMENT_METHOD']);

export function resolveSettingsErrorMessage(
  code: SettingsErrorCode,
  tSettingsErr: (key: string) => string,
  tLedgerErr: (key: string) => string,
): string {
  if (SETTINGS_SPECIFIC_CODES.has(code)) {
    return tSettingsErr(code);
  }
  return tLedgerErr(code);
}

export function resolveFieldError(
  fieldErrors: Record<string, string[]> | undefined,
  field: string,
  tFieldErr: (key: string) => string,
): string | null {
  const msg = fieldErrors?.[field]?.[0];
  if (!msg) return null;
  return tFieldErr(msg);
}
