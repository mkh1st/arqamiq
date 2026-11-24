import { normalizeDigits } from './money';

/**
 * Bangladeshi mobile numbers and the hidden e-mail that Better Auth needs for mobile-only users
 * (CONTEXT section 13). One person must always map to ONE identity however the number is typed,
 * otherwise "+8801712345678", "01712345678" and "০১৭১২৩৪৫৬৭৮" become three accounts.
 */
export const SYNTHETIC_EMAIL_DOMAIN = 'phone.arqamiq.app';

// Spaces (incl. NBSP and other Unicode spaces), separators and invisible direction/zero-width marks
// that come along when a number is pasted from a chat app.
const NOISE = /[\s  -‏‪-‮⁦-⁩﻿().-]/g;

/** '01712345678' | '+8801712345678' | '8801712345678' | '008801712345678' (any digits) -> '+8801712345678', else null. */
export function normalizeBdMobile(input: string): string | null {
  const s = normalizeDigits(input).replace(NOISE, '');
  if (!/^\+?\d+$/.test(s)) return null;
  const plus = s.startsWith('+');
  const digits = plus ? s.slice(1) : s;

  let national: string;
  if (digits.startsWith('00880')) national = plus ? '' : digits.slice(5); // "+00880..." makes no sense
  else if (digits.startsWith('880')) national = digits.slice(3);
  else if (digits.startsWith('0') && !plus) national = digits.slice(1);
  else return null;

  // 01[3-9]XXXXXXXX: 013-019 are the mobile operator prefixes
  return /^1[3-9]\d{8}$/.test(national) ? `+880${national}` : null;
}

export function syntheticEmail(e164: string): string {
  if (!/^\+8801[3-9]\d{8}$/.test(e164)) throw new Error('syntheticEmail needs an E.164 Bangladeshi mobile number');
  return `${e164}@${SYNTHETIC_EMAIL_DOMAIN}`;
}

export const isSyntheticEmail = (email: string): boolean => email.trim().toLowerCase().endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`);

export type ParsedIdentifier = { kind: 'email'; email: string; mobile: null } | { kind: 'mobile'; email: string; mobile: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The single "mobile or email" field of the login and signup forms. Typing the hidden synthetic
 * address as an e-mail is rejected so nobody can claim or probe someone's mobile identity that way.
 */
export function parseIdentifier(input: string): ParsedIdentifier | null {
  const s = input.trim();
  if (s.includes('@')) {
    const email = s.toLowerCase();
    if (email.length > 254 || !EMAIL.test(email) || isSyntheticEmail(email)) return null;
    return { kind: 'email', email, mobile: null };
  }
  const mobile = normalizeBdMobile(s);
  return mobile ? { kind: 'mobile', email: syntheticEmail(mobile), mobile } : null;
}
