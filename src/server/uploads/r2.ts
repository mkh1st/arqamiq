import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import type { AllowedUploadMime } from '@/lib/compress';

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
  publicBaseUrl: string | null;
}

const ACCOUNT_ID = /^[a-z0-9-]+$/i;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i;

export const MAX_PUT_EXPIRES_SEC = 300; // 5 min (CONTEXT §4.5)
export const MAX_GET_EXPIRES_SEC = 3600; // 1 h (CONTEXT §4.5)

export const MIME_EXT: Record<AllowedUploadMime, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};

/** Validates R2 environment configuration lazily at request time. Fails closed on missing/malformed values. */
export function readR2Env(env: Record<string, string | undefined>): R2Config {
  const accountId = env.R2_ACCOUNT_ID?.trim() ?? '';
  if (!ACCOUNT_ID.test(accountId)) throw new Error('R2_ACCOUNT_ID is required and must be alphanumeric/hyphens');

  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim() ?? '';
  if (!accessKeyId) throw new Error('R2_ACCESS_KEY_ID is required');

  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim() ?? '';
  if (!secretAccessKey) throw new Error('R2_SECRET_ACCESS_KEY is required');

  const bucket = env.R2_BUCKET?.trim() ?? '';
  if (!BUCKET_NAME.test(bucket)) throw new Error('R2_BUCKET is required and must be a valid bucket name');

  const endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  const rawPublic = env.R2_PUBLIC_BASE_URL?.trim();
  const publicBaseUrl = rawPublic && HTTPS_ORIGIN.test(rawPublic) ? rawPublic : null;

  return { accountId, accessKeyId, secretAccessKey, bucket, endpoint, publicBaseUrl };
}

/** `${tenantId}/${yyyy}/${mm}/${ulid}.${ext}` using Asia/Dhaka date. */
export function buildR2ObjectKey(tenantId: string, mime: AllowedUploadMime, now: Date = new Date()): string {
  const [yyyy, mm] = todayDhaka(now).split('-');
  return `${tenantId}/${yyyy}/${mm}/${ulid()}.${MIME_EXT[mime]}`;
}

const sha256Hex = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();

function amzTimestamps(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function encodeS3Path(raw: string): string {
  return raw
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export interface SignR2UrlOptions {
  method: 'PUT' | 'GET' | 'HEAD';
  createOnly?: boolean;
  key: string;
  contentType?: string;
  /** When provided on PUT, binds Content-Length in SigV4 so R2 rejects payloads exceeding the signed size. */
  contentLength?: number;
  expiresInSec: number;
  now?: Date;
}

/**
 * Generates an AWS Signature Version 4 presigned URL for Cloudflare R2 (region `auto`, service `s3`).
 * Enforces strict expiry bounds (PUT <= 5 min, GET <= 1 h) and binds `Content-Type` (and `Content-Length` when provided) on PUT.
 */
export function signR2Url(cfg: R2Config, opts: SignR2UrlOptions): string {
  const maxExp = opts.method === 'PUT' ? MAX_PUT_EXPIRES_SEC : MAX_GET_EXPIRES_SEC;
  if (!Number.isInteger(opts.expiresInSec) || opts.expiresInSec < 1 || opts.expiresInSec > maxExp) {
    throw new RangeError(`invalid expiresInSec: must be 1..${maxExp}`);
  }
  if (opts.method === 'PUT' && !opts.contentType) {
    throw new Error('contentType is required for PUT presign');
  }
  if (opts.method === 'PUT' && opts.contentLength !== undefined) {
    if (!Number.isInteger(opts.contentLength) || opts.contentLength < 1) {
      throw new RangeError('contentLength must be a positive integer');
    }
  }

  const now = opts.now ?? new Date();
  const { amzDate, dateStamp } = amzTimestamps(now);
  const region = 'auto';
  const service = 's3';
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;

  const baseUrl = new URL(cfg.endpoint);
  const host = baseUrl.host;
  const canonicalUri = `/${encodeURIComponent(cfg.bucket)}/${encodeS3Path(opts.key)}`;

  const headerPairs: [string, string][] = [['host', host]];
  if (opts.method === 'PUT') {
    headerPairs.push(['content-type', opts.contentType!.trim()]);
    if (opts.contentLength !== undefined) {
      headerPairs.push(['content-length', String(opts.contentLength)]);
    }
    if (opts.createOnly) headerPairs.push(['if-none-match', '*']);
  }
  headerPairs.sort(([a], [b]) => a.localeCompare(b));
  const signedHeaders = headerPairs.map(([k]) => k).join(';');
  const canonicalHeaders = headerPairs.map(([k, v]) => `${k}:${v}\n`).join('');

  const queryEntries: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(opts.expiresInSec)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];
  queryEntries.sort(([a], [b]) => a.localeCompare(b));
  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    opts.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmac(kSigning, stringToSign).toString('hex');

  return `${cfg.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

interface VoucherUpload {
  r2Key: string;
  mime: AllowedUploadMime;
  sizeBytes: number;
}

// Bind the object key to a single expense submission, tenant, effective user and real actor.
export function bindVoucherKey(cfg: R2Config, upload: VoucherUpload, userId: string, actorId: string, entryKey: string): string {
  const { r2Key, mime, sizeBytes } = upload;
  const signature = hmac(cfg.secretAccessKey, JSON.stringify(['expense-voucher', cfg.bucket, r2Key, mime, sizeBytes, userId, actorId, entryKey]));
  const dot = r2Key.lastIndexOf('.');
  return `${r2Key.slice(0, dot)}-${signature.toString('hex')}${r2Key.slice(dot)}`;
}

export async function verifyVoucherUpload(
  cfg: R2Config,
  upload: VoucherUpload,
  userId: string,
  actorId: string,
  entryKey: string,
): Promise<boolean> {
  const match = /^(.*)-([a-f0-9]{64})(\.[a-z0-9]+)$/.exec(upload.r2Key);
  if (!match || match[3] !== `.${MIME_EXT[upload.mime]}`) return false;
  const expected = bindVoucherKey(cfg, { ...upload, r2Key: match[1] + match[3] }, userId, actorId, entryKey);
  if (!timingSafeEqual(Buffer.from(upload.r2Key), Buffer.from(expected))) return false;

  const url = signR2Url(cfg, { method: 'HEAD', key: upload.r2Key, expiresInSec: 30 });
  const response = await fetch(url, { method: 'HEAD', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error('Voucher storage unavailable');
  return response.status === 200
    && response.headers.get('content-type') === upload.mime
    && response.headers.get('content-length') === String(upload.sizeBytes);
}
