import { normalizeBdMobile } from './mobile';
import { normalizeDigits } from './money';

export const WHATSAPP_TEXT_MAX_CHARS = 500;
export const WHATSAPP_ENCODED_TEXT_MAX_LEN = 1800;

export type WhatsappTemplateKey = 'receipt' | 'receipt_donor' | 'pledge_reminder' | 'general_notice';

const NOISE = /[\s\u00a0\u2000-\u200f\u202a-\u202e\u2066-\u2069\ufeff().-]/g;

/** Keys that must NEVER be interpolated into WhatsApp templates (PIN, password, secrets, tokens). */
const FORBIDDEN_VAR_KEY = /(?:^|_)(?:pin|pinhash|password|passwd|passcode|pwd|secret|otp|token)(?:$|_)/i;
const FORBIDDEN_TEMPLATE_WORD = /\b(?:pin|password|passcode|secret|otp)\b/i;

/**
 * Normalizes a donor/member mobile number into E.164 digits **without `+`** for `wa.me/<number>`.
 * Accepts Bangladeshi local (`01712345678`, `০১৭১২৩৪৫৬৭৮`), `+8801712345678`, `8801712345678`,
 * `008801712345678`, or valid international E.164 numbers (`+14155552671`, `00447911123456`).
 * Returns `null` when empty or invalid.
 */
export function normalizeWhatsappPhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const bd = normalizeBdMobile(trimmed);
  if (bd) return bd.slice(1); // strip '+' -> 8801XXXXXXXXX

  const cleaned = normalizeDigits(trimmed).replace(NOISE, '');
  if (!/^\+?\d+$/.test(cleaned)) return null;

  let intlDigits: string;
  if (cleaned.startsWith('+')) {
    intlDigits = cleaned.slice(1);
  } else if (cleaned.startsWith('00')) {
    intlDigits = cleaned.slice(2);
  } else if (cleaned.startsWith('0')) {
    // Unrecognized local number starting with single 0 (not valid BD 01[3-9]XXXXXXXX)
    return null;
  } else {
    intlDigits = cleaned;
  }

  // Reject malformed BD country-code numbers (e.g. 8801234567890) that normalizeBdMobile already rejected
  if (intlDigits.startsWith('880')) return null;

  // Standard E.164 length without '+': 7..15 digits, first digit non-zero
  return /^[1-9]\d{6,14}$/.test(intlDigits) ? intlDigits : null;
}

export interface TruncateResult {
  text: string;
  truncated: boolean;
}

/**
 * Normalizes excessive blank lines and enforces both character count and UTF-8 URL-encoded limits
 * so WhatsApp mobile/desktop clients never silently drop or break Bangla deep links.
 * Steps by Unicode code points (`Array.from`) so surrogate pairs/graphemes are never cut in half.
 */
export function truncateWhatsappText(
  raw: string,
  maxChars: number = WHATSAPP_TEXT_MAX_CHARS,
  maxEncodedLen: number = WHATSAPP_ENCODED_TEXT_MAX_LEN,
): TruncateResult {
  const safeMaxChars = Math.max(2, maxChars);
  const safeMaxEncoded = Math.max(12, maxEncodedLen);
  const cleaned = raw.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) return { text: '', truncated: false };

  const codePoints = Array.from(cleaned);
  let truncated = false;
  let sliced = codePoints;

  if (sliced.length > safeMaxChars) {
    sliced = sliced.slice(0, safeMaxChars - 1);
    truncated = true;
  }

  let candidate = truncated ? `${sliced.join('').trimEnd()}…` : sliced.join('');
  if (encodeURIComponent(candidate).length <= safeMaxEncoded) {
    return { text: candidate, truncated };
  }

  // Bangla UTF-8 takes 9 chars per code point when percent-encoded (`%E0%A6%85`).
  // Shrink code point by code point until URL-encoded payload fits `safeMaxEncoded`.
  truncated = true;
  const suffix = '…';
  while (sliced.length > 0) {
    candidate = `${sliced.join('').trimEnd()}${suffix}`;
    if (encodeURIComponent(candidate).length <= safeMaxEncoded) {
      return { text: candidate, truncated: true };
    }
    const step = Math.max(1, Math.floor(sliced.length * 0.1));
    sliced = sliced.slice(0, Math.max(0, sliced.length - step));
  }

  return { text: suffix, truncated: true };
}

export interface BuildWhatsappLinkInput {
  phone?: string | null;
  text: string;
  maxChars?: number;
  maxEncodedLen?: number;
}

export interface BuildWhatsappLinkResult {
  href: string;
  phone: string | null;
  text: string;
  truncated: boolean;
}

/**
 * Builds a single-recipient `https://wa.me/<number>?text=<encoded>` link, or `https://wa.me/?text=<encoded>`
 * when no recipient phone number is supplied. Never inserts `+` into the path.
 */
export function buildWhatsappLink({
  phone,
  text,
  maxChars = WHATSAPP_TEXT_MAX_CHARS,
  maxEncodedLen = WHATSAPP_ENCODED_TEXT_MAX_LEN,
}: BuildWhatsappLinkInput): BuildWhatsappLinkResult {
  const normalizedPhone = normalizeWhatsappPhone(phone);
  const clipped = truncateWhatsappText(text, maxChars, maxEncodedLen);
  const target = normalizedPhone ? `https://wa.me/${normalizedPhone}` : 'https://wa.me/';
  const href = `${target}?text=${encodeURIComponent(clipped.text)}`;
  return {
    href,
    phone: normalizedPhone,
    text: clipped.text,
    truncated: clipped.truncated,
  };
}

export const WHATSAPP_TEMPLATES: Readonly<Record<'bn' | 'en', Readonly<Record<WhatsappTemplateKey, string>>>> = {
  bn: {
    receipt: '{institution} — রসিদ {receiptNo} ({amount})। যাচাই লিংক: {url}',
    receipt_donor: 'আসসালামু আলাইকুম {donor}, {institution}-এ আপনার অনুদান ({amount}) গৃহীত হয়েছে। রসিদ {receiptNo}: {url}',
    pledge_reminder: 'আসসালামু আলাইকুম {donor}, {institution}-এ আপনার {period} বাবদ নির্ধারিত অনুদান {amount} স্মরণ করিয়ে দেওয়া হলো। বিস্তারিত: {url}',
    general_notice: 'আসসালামু আলাইকুম {donor}, {institution} থেকে শুভেচ্ছা। বিস্তারিত: {url}',
  },
  en: {
    receipt: '{institution} — Receipt {receiptNo} ({amount}). Verify: {url}',
    receipt_donor: 'Assalamu Alaikum {donor}, thank you for your contribution ({amount}) to {institution}. Receipt {receiptNo}: {url}',
    pledge_reminder: 'Assalamu Alaikum {donor}, a gentle reminder from {institution} for {period} ({amount}). Details: {url}',
    general_notice: 'Assalamu Alaikum {donor}, greetings from {institution}. Details: {url}',
  },
};

export function containsSecretKeyword(text: string): boolean {
  return FORBIDDEN_TEMPLATE_WORD.test(text);
}

/**
 * Renders a WhatsApp message template with `{placeholder}` variables.
 * Secret-like keys (`pin`, `password`, `secret`, `otp`, `token`) are stripped/ignored even if provided.
 */
export function renderWhatsappTemplate(
  template: string,
  vars: object,
): string {
  const dict = vars as Readonly<Record<string, unknown>>;
  const rendered = template.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, rawKey: string) => {
    const compactKey = rawKey.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (FORBIDDEN_VAR_KEY.test(compactKey)) return '';
    const value = dict[rawKey];
    if (value === null || value === undefined) return '';
    return String(value).trim();
  });

  return rendered.replace(/[ \t]{2,}/g, ' ').replace(/ ,/g, ',').trim();
}

export interface ShareNavigatorLike {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
}

/** Feature-detects Web Share API file sharing (`navigator.share` + `navigator.canShare({ files })`). */
export function canShareFiles(nav: ShareNavigatorLike | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
  try {
    const probeFile =
      typeof File === 'function'
        ? new File([''], 'receipt.pdf', { type: 'application/pdf' })
        : ({ name: 'receipt.pdf', type: 'application/pdf' } as unknown as File);
    return Boolean(nav.canShare({ files: [probeFile] }));
  } catch {
    return false;
  }
}

export type FileShareOutcome = 'shared' | 'fallback' | 'cancelled';

export interface ShareFileOrFallbackOptions {
  file: File;
  title?: string;
  text?: string;
  nav?: ShareNavigatorLike;
  downloadFallback: () => void;
}

/**
 * Opens the native OS share sheet with the generated receipt file when supported (so the user
 * can choose WhatsApp, a contact, or a group), or falls back to downloading the file cleanly
 * on desktop/unsupported browsers. User cancellation (`AbortError`) does not trigger download.
 */
export async function shareFileOrFallback({
  file,
  title,
  text,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  downloadFallback,
}: ShareFileOrFallbackOptions): Promise<FileShareOutcome> {
  if (canShareFiles(nav) && nav?.share) {
    try {
      await nav.share({ files: [file], title, text });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Browser/OS refused share call -> download fallback instead of losing the file
    }
  }

  downloadFallback();
  return 'fallback';
}

/** Triggers a browser download from a generated Blob cleanly without static PDF imports. */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2_000);
}
