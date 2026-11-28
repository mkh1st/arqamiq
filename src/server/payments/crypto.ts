import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_BYTES = 32;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type PaymentCryptoErrorCode = 'MISSING_KEY' | 'INVALID_KEY' | 'INVALID_CIPHERTEXT' | 'DECRYPT_FAILED';

export class PaymentCryptoError extends Error {
  constructor(
    public readonly code: PaymentCryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentCryptoError';
  }
}

function decodeBase64Strict(value: string, expectedBytes?: number): Buffer | null {
  if (value.length === 0) {
    return expectedBytes === undefined ? Buffer.alloc(0) : null;
  }
  if (!BASE64_RE.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (expectedBytes !== undefined && buf.length !== expectedBytes) return null;
  return buf;
}

/**
 * Resolves and validates a 32-byte AES-256 key from `explicitKey` (for deterministic tests)
 * or `process.env.ENCRYPTION_KEY`. Never falls back to a hardcoded secret.
 */
export function resolveEncryptionKey(explicitKey?: string | Buffer): Buffer {
  if (Buffer.isBuffer(explicitKey)) {
    if (explicitKey.length !== KEY_BYTES) {
      throw new PaymentCryptoError('INVALID_KEY', 'Encryption key must be exactly 32 bytes');
    }
    return explicitKey;
  }

  const raw = explicitKey !== undefined ? explicitKey : process.env.ENCRYPTION_KEY;
  if (raw === undefined || raw.trim().length === 0) {
    throw new PaymentCryptoError('MISSING_KEY', 'ENCRYPTION_KEY is not configured');
  }

  const trimmed = raw.trim();
  const decoded = decodeBase64Strict(trimmed, KEY_BYTES);
  if (!decoded) {
    throw new PaymentCryptoError('INVALID_KEY', 'ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  }
  return decoded;
}

/**
 * Encrypts UTF-8 plaintext using AES-256-GCM with a random 12-byte IV and 16-byte auth tag.
 * Output format: `v1:<iv_b64>:<tag_b64>:<cipher_b64>`.
 */
export function encryptText(plaintext: string, explicitKey?: string | Buffer): string {
  const key = resolveEncryptionKey(explicitKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a `v1:<iv_b64>:<tag_b64>:<cipher_b64>` payload encrypted with `encryptText`.
 * Rejects tampered payloads, wrong keys, or malformed envelopes.
 */
export function decryptText(encoded: string, explicitKey?: string | Buffer): string {
  const key = resolveEncryptionKey(explicitKey);
  if (typeof encoded !== 'string' || encoded.length === 0) {
    throw new PaymentCryptoError('INVALID_CIPHERTEXT', 'Encrypted payload is empty');
  }

  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new PaymentCryptoError('INVALID_CIPHERTEXT', 'Unsupported encrypted payload format');
  }

  const iv = decodeBase64Strict(parts[1]!, IV_BYTES);
  const tag = decodeBase64Strict(parts[2]!, AUTH_TAG_BYTES);
  const ciphertext = decodeBase64Strict(parts[3]!);
  if (!iv || !tag || !ciphertext) {
    throw new PaymentCryptoError('INVALID_CIPHERTEXT', 'Malformed encrypted payload encoding');
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new PaymentCryptoError('DECRYPT_FAILED', 'Failed to authenticate or decrypt payload');
  }
}

/** Encrypts a JSON-serializable provider config object using AES-256-GCM. */
export function encryptSecretJson(payload: unknown, explicitKey?: string | Buffer): string {
  return encryptText(JSON.stringify(payload), explicitKey);
}

/** Decrypts and parses a JSON provider config object encrypted via `encryptSecretJson`. */
export function decryptSecretJson<T = unknown>(encoded: string, explicitKey?: string | Buffer): T {
  const json = decryptText(encoded, explicitKey);
  try {
    return JSON.parse(json) as T;
  } catch {
    throw new PaymentCryptoError('DECRYPT_FAILED', 'Decrypted payload is not valid JSON');
  }
}
