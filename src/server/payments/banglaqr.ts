import { eq } from 'drizzle-orm';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { displayName } from '@/lib/display-name';
import { trimText } from '@/lib/text';

export type BanglaQrMethodType = 'bangla_qr' | 'bkash' | 'nagad';

export interface BanglaQrMethodSource {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
  accountNumber: string | null;
  isActive: boolean;
}

export interface BanglaQrDisplayDto {
  paymentMethodId: string;
  label: string;
  type: BanglaQrMethodType;
  accountNumber: string | null;
  details: string;
  qrPayload: string;
}

export interface BuildStaticBanglaQrInput {
  paymentMethodId: string;
  type: BanglaQrMethodType;
  label: string;
  accountNumber: string | null;
  merchantName: string;
  city?: string;
}

const ELIGIBLE_QR_TYPES: ReadonlySet<string> = new Set<BanglaQrMethodType>(['bangla_qr', 'bkash', 'nagad']);

const TYPE_SORT_RANK: Readonly<Record<BanglaQrMethodType, number>> = {
  bangla_qr: 0,
  bkash: 1,
  nagad: 2,
};

/** Type guard for payment method types eligible for static Bangla QR / MFS display cards. */
export function isBanglaQrEligibleType(type: string): type is BanglaQrMethodType {
  return ELIGIBLE_QR_TYPES.has(type);
}

function sanitizeTlvValue(raw: string, maxBytes: number): string {
  const cleaned = trimText(raw).replace(/[\u0000-\u001F\u007F]/g, ' ');
  let out = '';
  let used = 0;
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > maxBytes) break;
    out += ch;
    used += chBytes;
  }
  return out;
}

function tlv(tag: string, value: string): string {
  const bytes = Buffer.byteLength(value, 'utf8');
  const len = String(bytes).padStart(2, '0');
  return `${tag}${len}${value}`;
}

/** Standard EMVCo CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over UTF-8 payload bytes. */
function crc16Ccitt(payload: string): string {
  const buf = Buffer.from(payload, 'utf8');
  let crc = 0xffff;
  for (const byte of buf) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Builds a deterministic, EMVCo-formatted static merchant Bangla QR payload string
 * using only public merchant metadata (never reads or embeds `configEncrypted`).
 */
export function buildStaticBanglaQrPayload(input: BuildStaticBanglaQrInput): string {
  const account = sanitizeTlvValue(input.accountNumber ?? input.paymentMethodId, 48) || input.paymentMethodId;
  const label = sanitizeTlvValue(input.label, 40) || 'Merchant';
  const merchantName = sanitizeTlvValue(input.merchantName, 25) || 'ArqamiQ Institution';
  const city = sanitizeTlvValue(input.city ?? 'Dhaka', 15) || 'Dhaka';
  const methodId = sanitizeTlvValue(input.paymentMethodId, 32);

  const merchantAccountInfo = [
    tlv('00', `bd.banglaqr.${input.type}`),
    tlv('01', account),
    tlv('02', label),
  ].join('');

  const additionalData = [tlv('01', label), tlv('05', methodId)].join('');

  const unsigned = [
    tlv('00', '01'), // Payload Format Indicator
    tlv('01', '11'), // Static Merchant QR
    tlv('26', merchantAccountInfo),
    tlv('52', '8398'), // Charitable & social service organizations
    tlv('53', '050'), // BDT (ISO 4217 numeric 050)
    tlv('58', 'BD'),
    tlv('59', merchantName),
    tlv('60', city),
    tlv('62', additionalData),
    '6304',
  ].join('');

  return `${unsigned}${crc16Ccitt(unsigned)}`;
}

/**
 * Maps an active `bangla_qr` / `bkash` / `nagad` payment method row into a safe public DTO.
 * Explicitly picks only public fields (`id`, `type`, `label`, `accountNumber`) and never reads `configEncrypted`.
 */
export function buildBanglaQrDisplayDto(
  pm: BanglaQrMethodSource,
  merchantName: string,
): BanglaQrDisplayDto | null {
  if (!pm.isActive || !isBanglaQrEligibleType(pm.type)) return null;
  const label = trimText(pm.label);
  const accountNumber = pm.accountNumber ? trimText(pm.accountNumber) : null;
  const cleanAccount = accountNumber && accountNumber.length > 0 ? accountNumber : null;
  const cleanMerchant = trimText(merchantName) || 'Institution';
  const details = cleanAccount ? `${cleanMerchant} · ${label} (${cleanAccount})` : `${cleanMerchant} · ${label}`;

  return {
    paymentMethodId: pm.id,
    label,
    type: pm.type,
    accountNumber: cleanAccount,
    details,
    qrPayload: buildStaticBanglaQrPayload({
      paymentMethodId: pm.id,
      type: pm.type,
      label,
      accountNumber: cleanAccount,
      merchantName: cleanMerchant,
    }),
  };
}

/** Filters and sorts active Bangla QR / MFS display DTOs (`bangla_qr` first, then `bkash`, `nagad`). */
export function buildBanglaQrDisplays(
  methods: readonly BanglaQrMethodSource[],
  merchantName: string,
): BanglaQrDisplayDto[] {
  return methods
    .map((m) => buildBanglaQrDisplayDto(m, merchantName))
    .filter((dto): dto is BanglaQrDisplayDto => dto !== null)
    .sort((a, b) => TYPE_SORT_RANK[a.type] - TYPE_SORT_RANK[b.type] || a.label.localeCompare(b.label));
}

/**
 * Loads active Bangla QR & MFS payment methods for `ctx.tenant.id` via `createTenantDb`
 * and returns safe public `BanglaQrDisplayDto[]` (never reads or exposes `configEncrypted`).
 */
export async function listTenantBanglaQrDisplays(
  ctx: Ctx,
  deps: TenantDbDeps,
  locale: 'bn' | 'en' = 'bn',
): Promise<BanglaQrDisplayDto[]> {
  const tdb = createTenantDb(ctx, deps);
  const rows = await tdb.select(tables.paymentMethods, eq(tables.paymentMethods.isActive, true));
  const safeRows: BanglaQrMethodSource[] = rows.map((r) => ({
    id: r.id,
    type: r.type,
    label: r.label,
    accountNumber: r.accountNumber,
    isActive: r.isActive,
  }));
  const merchantName = displayName({ name: ctx.tenant.name, nameBn: ctx.tenant.nameBn }, locale);
  return buildBanglaQrDisplays(safeRows, merchantName);
}
