import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';

const PIN_RE = /^\d{6}$/;
const HEX_RE = /^[0-9a-f]+$/i;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const KEY_LEN = 64;
const SALT_BYTES = 16;

/** Generates a cryptographically random 6-digit Donor PIN (`000000`–`999999`). */
export function generateDonorPin(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/**
 * Hashes a 6-digit Donor PIN with Node `scryptSync` and a random 16-byte salt.
 * Format: `scrypt$<saltHex>$<hashHex>`. Never pass plain PINs to logs or audit.
 */
export function hashDonorPin(pin: string): string {
  if (!PIN_RE.test(pin)) {
    throw new Error('Donor PIN must be 6 ASCII digits');
  }
  const salt = randomBytes(SALT_BYTES);
  const hash = scryptSync(pin, salt, KEY_LEN, SCRYPT_PARAMS);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/**
 * Verifies a 6-digit Donor PIN against a stored `scrypt$<saltHex>$<hashHex>` string
 * using constant-time `timingSafeEqual`. Returns `false` on any mismatch or malformed hash.
 */
export function verifyDonorPin(pin: string, stored: string): boolean {
  if (!PIN_RE.test(pin) || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [algo, saltHex, hashHex] = parts;
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  if (saltHex.length < SALT_BYTES * 2 || saltHex.length % 2 !== 0 || !HEX_RE.test(saltHex)) return false;
  if (hashHex.length < 32 || hashHex.length % 2 !== 0 || !HEX_RE.test(hashHex)) return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const derived = scryptSync(pin, salt, expected.length, SCRYPT_PARAMS);
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
