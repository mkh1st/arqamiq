import type { SettingsErrorCode } from '@/server/settings/service';

export const PAYMENT_METHOD_TYPE_LIST = ['cash', 'bank', 'bkash', 'nagad', 'bangla_qr'] as const;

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
