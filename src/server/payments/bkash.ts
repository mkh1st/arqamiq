import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  createTenantDb,
  findBkashIntentForConfirm,
  resolveTenantSystemCtx,
  runSystemTenantLedgerWrite,
  tables,
  type Ctx,
  type PaymentIntentRow,
  type TenantDbDeps,
} from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import { normalizeBdMobile } from '@/lib/mobile';
import { MAX_POISHA, toPoisha } from '@/lib/money';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, effectiveRule, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import {
  postEntryTx,
  type JournalEntryRow,
  type ReceiptRow,
} from '@/server/ledger/post';
import { poishaAmountSchema } from '@/server/ledger/schemas';
import { decryptSecretJson, PaymentCryptoError } from './crypto';

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const PAYLOAD_SECRET_KEY =
  /password|passwd|passcode|^pwd|token|secret|apikey|appkey|appsecret|authorization|cookie|credential|configencrypted|signature|^otp|cvv|pin$|pinhash/;
const MAX_PAYLOAD_DEPTH = 6;

const BKASH_SANDBOX_BASE_URL = 'https://tokenized.sandbox.bka.sh/v1.2.0-beta';
const BKASH_LIVE_BASE_URL = 'https://tokenized.pay.bka.sh/v1.2.0-beta';

export const bkashProviderConfigSchema = z.object({
  appKey: z.string().min(1).optional(),
  appSecret: z.string().min(1).optional(),
  username: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  webhookSecret: z.string().min(1).optional(),
  sandbox: z.boolean().optional().default(true),
  checkoutEnabled: z.boolean().optional(),
  baseUrl: z.string().url().optional(),
});

export type BkashProviderConfig = z.infer<typeof bkashProviderConfigSchema>;

export interface BkashMerchantMeta {
  hasMerchant: boolean;
  checkoutEnabled: boolean;
  sandbox: boolean;
}

/**
 * Safely inspects encrypted bKash merchant config without exposing secrets.
 */
export function readBkashMerchantMeta(
  configEncrypted: string | null,
  encryptionKey?: string | Buffer,
): BkashMerchantMeta {
  if (!configEncrypted) {
    return { hasMerchant: false, checkoutEnabled: false, sandbox: true };
  }
  try {
    const raw = decryptSecretJson(configEncrypted, encryptionKey);
    const parsed = bkashProviderConfigSchema.safeParse(raw);
    if (!parsed.success) {
      return { hasMerchant: false, checkoutEnabled: false, sandbox: true };
    }
    const d = parsed.data;
    const hasMerchant = Boolean(d.appKey && d.appSecret && d.username && d.password);
    return {
      hasMerchant,
      checkoutEnabled: hasMerchant && Boolean(d.checkoutEnabled),
      sandbox: d.sandbox,
    };
  } catch {
    return { hasMerchant: false, checkoutEnabled: false, sandbox: true };
  }
}

export interface BkashCreatePaymentInput {
  intentId: string;
  amount: number;
  currency: 'BDT';
  callbackURL: string;
  payerReference: string;
  merchantInvoiceNumber: string;
  config: BkashProviderConfig | null;
}

export interface BkashCreatePaymentResult {
  paymentID: string;
  bkashURL: string;
  transactionStatus?: string;
  raw?: Record<string, unknown>;
}

export interface BkashGatewayPaymentStatus {
  paymentID: string;
  trxID: string | null;
  transactionStatus: string;
  amountPoisha: number;
  feePoisha?: number;
  currency?: string;
  customerMsisdn?: string | null;
  statusCode?: string;
  statusMessage?: string;
  raw?: Record<string, unknown>;
}

export interface BkashGatewayAdapter {
  createPayment(input: BkashCreatePaymentInput): Promise<BkashCreatePaymentResult>;
  executePayment(input: { paymentID: string; config: BkashProviderConfig | null }): Promise<BkashGatewayPaymentStatus>;
  queryPayment(input: { paymentID: string; config: BkashProviderConfig | null }): Promise<BkashGatewayPaymentStatus>;
}

export class BkashGatewayError extends Error {
  constructor(
    public readonly code: 'PAYMENT_GATEWAY_ERROR' | 'PAYMENT_CONFIG_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'BkashGatewayError';
  }
}

/** Converts integer poisha to an exact 2-decimal Taka string without float arithmetic. */
export function poishaToTakaString(poisha: number): string {
  if (!Number.isSafeInteger(poisha) || poisha <= 0 || poisha > MAX_POISHA) {
    throw new LedgerError('INVALID_INPUT');
  }
  const paisa = poisha % 100;
  const taka = (poisha - paisa) / 100;
  return `${taka}.${String(paisa).padStart(2, '0')}`;
}

/** Deep-redacts secrets, tokens, and credentials before persisting gateway payloads. */
export function sanitizeGatewayPayload(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_PAYLOAD_DEPTH) return '[redacted]';
  if (Array.isArray(value)) return value.map((v) => sanitizeGatewayPayload(v, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    out[k] = PAYLOAD_SECRET_KEY.test(norm) ? '[redacted]' : sanitizeGatewayPayload(v, depth + 1);
  }
  return out;
}

/** Computes a lowercase hex HMAC-SHA256 signature for bKash webhook payloads. */
export function signBkashWebhookPayload(rawBody: string | Buffer, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Constant-time HMAC-SHA256 verification for bKash webhook payloads.
 * Accepts hex (with optional `sha256=` prefix) or 32-byte base64 signatures.
 */
export function verifyBkashWebhookSignature(args: {
  rawBody: string | Buffer;
  signatureHeader: string | null | undefined;
  secret: string | null | undefined;
}): boolean {
  const { rawBody, signatureHeader, secret } = args;
  if (!secret || !signatureHeader) return false;

  const trimmed = signatureHeader.trim();
  if (trimmed.length === 0) return false;
  const stripped = trimmed.toLowerCase().startsWith('sha256=') ? trimmed.slice(7).trim() : trimmed;

  let actual: Buffer | null = null;
  if (HEX_64_RE.test(stripped)) {
    actual = Buffer.from(stripped, 'hex');
  } else if (BASE64_RE.test(stripped)) {
    const decoded = Buffer.from(stripped, 'base64');
    if (decoded.length === 32) actual = decoded;
  }
  if (!actual || actual.length !== 32) return false;

  const expected = createHmac('sha256', secret).update(rawBody).digest();
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

function parseGatewayAmountPoisha(rawAmount: unknown): number {
  if (typeof rawAmount !== 'string' && typeof rawAmount !== 'number') {
    throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Missing gateway amount');
  }
  try {
    return toPoisha(String(rawAmount));
  } catch {
    throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Invalid gateway amount');
  }
}

async function postBkashJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  } catch {
    throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Gateway request failed');
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Gateway returned non-JSON response');
  }

  if (!res.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', `Gateway HTTP ${res.status}`);
  }
  return data as Record<string, unknown>;
}

/**
 * Sandbox/production HTTP adapter for bKash Tokenized Checkout.
 * Requires valid credentials in decrypted `config` at call time (never uses hardcoded fallbacks).
 */
export function createBkashHttpAdapter(fetchImpl: typeof fetch = fetch): BkashGatewayAdapter {
  const resolveBaseAndCreds = (config: BkashProviderConfig | null) => {
    if (!config?.appKey || !config.appSecret || !config.username || !config.password) {
      throw new BkashGatewayError('PAYMENT_CONFIG_ERROR', 'Incomplete bKash merchant configuration');
    }
    const baseUrl = (config.baseUrl ?? (config.sandbox === false ? BKASH_LIVE_BASE_URL : BKASH_SANDBOX_BASE_URL)).replace(
      /\/+$/,
      '',
    );
    return {
      baseUrl,
      appKey: config.appKey,
      appSecret: config.appSecret,
      username: config.username,
      password: config.password,
    };
  };

  const grantToken = async (config: BkashProviderConfig | null) => {
    const creds = resolveBaseAndCreds(config);
    const tokenRes = await postBkashJson(
      fetchImpl,
      `${creds.baseUrl}/tokenized/checkout/token/grant`,
      { username: creds.username, password: creds.password },
      { app_key: creds.appKey, app_secret: creds.appSecret },
    );
    const idToken = typeof tokenRes.id_token === 'string' ? tokenRes.id_token : null;
    if (!idToken) {
      throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Gateway token grant failed');
    }
    return { baseUrl: creds.baseUrl, appKey: creds.appKey, idToken };
  };

  const mapStatusResponse = (
    paymentID: string,
    data: Record<string, unknown>,
  ): BkashGatewayPaymentStatus => {
    const status = typeof data.transactionStatus === 'string' ? data.transactionStatus : '';
    const amountPoisha =
      data.amount !== undefined && data.amount !== null ? parseGatewayAmountPoisha(data.amount) : 0;
    const feePoisha =
      data.feeAmount !== undefined && data.feeAmount !== null && String(data.feeAmount).trim() !== ''
        ? parseGatewayAmountPoisha(data.feeAmount)
        : 0;
    return {
      paymentID: typeof data.paymentID === 'string' ? data.paymentID : paymentID,
      trxID: typeof data.trxID === 'string' && data.trxID.length > 0 ? data.trxID : null,
      transactionStatus: status,
      amountPoisha,
      feePoisha,
      currency: typeof data.currency === 'string' ? data.currency : undefined,
      customerMsisdn: typeof data.customerMsisdn === 'string' ? data.customerMsisdn : null,
      statusCode: typeof data.statusCode === 'string' ? data.statusCode : undefined,
      statusMessage: typeof data.statusMessage === 'string' ? data.statusMessage : undefined,
      raw: data,
    };
  };

  return {
    async createPayment(input) {
      const { baseUrl, appKey, idToken } = await grantToken(input.config);
      const data = await postBkashJson(
        fetchImpl,
        `${baseUrl}/tokenized/checkout/create`,
        { Authorization: idToken, 'X-APP-Key': appKey },
        {
          mode: '0011',
          payerReference: input.payerReference,
          callbackURL: input.callbackURL,
          amount: poishaToTakaString(input.amount),
          currency: input.currency,
          intent: 'sale',
          merchantInvoiceNumber: input.merchantInvoiceNumber,
        },
      );
      if (typeof data.paymentID !== 'string' || typeof data.bkashURL !== 'string') {
        throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Invalid createPayment response');
      }
      return {
        paymentID: data.paymentID,
        bkashURL: data.bkashURL,
        transactionStatus: typeof data.transactionStatus === 'string' ? data.transactionStatus : undefined,
        raw: data,
      };
    },

    async executePayment({ paymentID, config }) {
      const { baseUrl, appKey, idToken } = await grantToken(config);
      const data = await postBkashJson(
        fetchImpl,
        `${baseUrl}/tokenized/checkout/execute`,
        { Authorization: idToken, 'X-APP-Key': appKey },
        { paymentID },
      );
      return mapStatusResponse(paymentID, data);
    },

    async queryPayment({ paymentID, config }) {
      const { baseUrl, appKey, idToken } = await grantToken(config);
      const data = await postBkashJson(
        fetchImpl,
        `${baseUrl}/tokenized/checkout/payment/status`,
        { Authorization: idToken, 'X-APP-Key': appKey },
        { paymentID },
      );
      return mapStatusResponse(paymentID, data);
    },
  };
}

export const bkashHttpAdapter = createBkashHttpAdapter();

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const optionalNullableId = z
  .string()
  .transform((v) => {
    const trimmed = trimText(v);
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine((v) => v === null || v.length <= 64, 'tooLong')
  .nullish()
  .transform((v) => v ?? null);

const optionalNormalizedMobile = z
  .string()
  .transform((v) => trimText(v))
  .nullish()
  .transform((v, ctx): string | null => {
    if (!v || v.length === 0) return null;
    const normalized = normalizeBdMobile(v);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'invalid' });
      return null;
    }
    return normalized;
  });

export const createBkashCheckoutSchema = z.object({
  paymentMethodId: requiredId,
  fundId: requiredId,
  headId: requiredId,
  subtypeId: optionalNullableId,
  donorId: optionalNullableId,
  pledgeId: optionalNullableId,
  payerMobile: optionalNormalizedMobile,
  amount: poishaAmountSchema,
  callbackURL: z
    .string()
    .transform(trimText)
    .refine((v) => {
      try {
        const u = new URL(v);
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        return false;
      }
    }, 'invalid')
    .refine((v) => v.length <= 500, 'tooLong'),
});

export type CreateBkashCheckoutInput = z.infer<typeof createBkashCheckoutSchema>;

export interface CreateBkashCheckoutResultData {
  intentId: string;
  intent: PaymentIntentRow;
  paymentID: string;
  bkashURL: string;
}

export interface BkashCheckoutOpts {
  gateway?: BkashGatewayAdapter;
  encryptionKey?: string | Buffer;
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function decryptProviderConfig(
  configEncrypted: string | null,
  encryptionKey?: string | Buffer,
): BkashProviderConfig | null {
  if (!configEncrypted) return null;
  try {
    const raw = decryptSecretJson(configEncrypted, encryptionKey);
    const parsed = bkashProviderConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new LedgerError('PAYMENT_CONFIG_ERROR');
    }
    return parsed.data;
  } catch (err) {
    if (err instanceof LedgerError) throw err;
    if (err instanceof PaymentCryptoError) throw new LedgerError('PAYMENT_CONFIG_ERROR');
    throw new LedgerError('PAYMENT_CONFIG_ERROR');
  }
}

/**
 * Creates a bKash checkout intent (`created -> pending`), validates tenant master data via
 * `createTenantDb(ctx, deps, { ledgerWriter: true })`, decrypts optional provider credentials,
 * invokes `gateway.createPayment`, and writes the `payment_intent.create` audit row.
 */
export async function createBkashCheckoutIntent(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: BkashCheckoutOpts = {},
): Promise<ActionResult<CreateBkashCheckoutResultData>> {
  const parsed = createBkashCheckoutSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();
  const gateway = opts.gateway ?? bkashHttpAdapter;

  try {
    assertWritable(ctx);
    requireHasCapability(ctx, 'entry.income');

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    // Phase 1: Validate all tenant records and persist intent as 'created' without holding DB lock during HTTP call.
    const { createdIntent, config } = await tdb.write(async (w) => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const entryDate = todayDhaka(now);
      const incomeRule = effectiveRule(ctx, 'entry.income');
      const assignedHeadIds =
        incomeRule === 'assignedHeadToday' || incomeRule === 'assignedHead'
          ? (await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id))).map(
              (s) => s.headId,
            )
          : undefined;
      requireCan(ctx, 'entry.income', { headId: input.headId, assignedHeadIds, entryDate }, now);

      const paymentMethod = await w.require(tables.paymentMethods, input.paymentMethodId);
      if (!paymentMethod.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');
      if (paymentMethod.type !== 'bkash') {
        throw new LedgerError('INVALID_INPUT', { paymentMethodId: ['invalid'] });
      }
      const decryptedConfig = decryptProviderConfig(paymentMethod.configEncrypted, opts.encryptionKey);

      const fund = await w.require(tables.funds, input.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      const head = await w.require(tables.heads, input.headId);
      if (!head.isActive) throw new LedgerError('HEAD_INACTIVE');
      if (head.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      if (head.kind !== 'income') throw new LedgerError('HEAD_KIND_MISMATCH');
      if (head.scope === 'fund') {
        const allowedFunds = await w.select(tables.headFunds, eq(tables.headFunds.headId, head.id));
        if (!allowedFunds.some((hf) => hf.fundId === fund.id)) throw new LedgerError('HEAD_NOT_IN_FUND');
      }

      if (input.subtypeId) {
        const subtype = await w.require(tables.headSubtypes, input.subtypeId);
        if (subtype.headId !== head.id) throw new LedgerError('SUBTYPE_MISMATCH');
        if (!subtype.isActive) throw new LedgerError('SUBTYPE_INACTIVE');
      }

      if (input.donorId) {
        const donor = await w.require(tables.donors, input.donorId);
        if (!donor.isActive) throw new LedgerError('DONOR_INACTIVE');
      }

      if (input.pledgeId) {
        const pledge = await w.require(tables.pledges, input.pledgeId);
        if (pledge.status !== 'active') throw new LedgerError('PLEDGE_NOT_ACTIVE');
        if (pledge.fundId !== fund.id || pledge.headId !== head.id) {
          throw new LedgerError('PLEDGE_FUND_HEAD_MISMATCH');
        }
        if (input.donorId && input.donorId !== pledge.donorId) {
          throw new LedgerError('INVALID_INPUT', { donorId: ['mismatch'] });
        }
      }

      const row = await w.insert(tables.paymentIntents, {
        id: ulid(),
        paymentMethodId: paymentMethod.id,
        provider: 'bkash',
        providerRef: null,
        providerTxnId: null,
        amount: input.amount,
        fundId: fund.id,
        headId: head.id,
        subtypeId: input.subtypeId,
        donorId: input.donorId,
        pledgeId: input.pledgeId,
        payerMobile: input.payerMobile,
        status: 'created',
        rawPayload: null,
        entryId: null,
        reconciledBy: null,
        createdAt: now,
        updatedAt: now,
      });

      return { createdIntent: row, config: decryptedConfig };
    });

    // Phase 2: Call bKash gateway createPayment, then transition intent to 'pending' or 'failed'.
    let createRes: BkashCreatePaymentResult;
    try {
      createRes = await gateway.createPayment({
        intentId: createdIntent.id,
        amount: createdIntent.amount,
        currency: 'BDT',
        callbackURL: input.callbackURL,
        payerReference: createdIntent.payerMobile ?? createdIntent.id,
        merchantInvoiceNumber: createdIntent.id,
        config,
      });
    } catch (err) {
      await tdb.write(async (w) => {
        await w.update(tables.paymentIntents, createdIntent.id, {
          status: 'failed',
          rawPayload: sanitizeGatewayPayload({
            stage: 'create',
            error: err instanceof Error ? err.message : 'gateway_error',
          }),
          updatedAt: now,
        });
        await audit(w, ctx, {
          action: 'payment_intent.fail',
          entityType: 'payment_intent',
          entityId: createdIntent.id,
          before: { status: 'created' },
          after: { status: 'failed', stage: 'create' },
          ipAddress: opts.ipAddress ?? null,
          userAgent: opts.userAgent ?? null,
        });
      });
      if (err instanceof BkashGatewayError) {
        return { ok: false, code: err.code };
      }
      return { ok: false, code: 'PAYMENT_GATEWAY_ERROR' };
    }

    const updatedIntent = await tdb.write(async (w) => {
      const row = await w.update(tables.paymentIntents, createdIntent.id, {
        status: 'pending',
        providerRef: createRes.paymentID,
        rawPayload: sanitizeGatewayPayload(createRes.raw ?? { paymentID: createRes.paymentID }),
        updatedAt: now,
      });
      if (!row) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'payment_intent.create',
        entityType: 'payment_intent',
        entityId: row.id,
        before: { status: 'created' },
        after: {
          status: 'pending',
          provider: 'bkash',
          providerRef: createRes.paymentID,
          amount: row.amount,
          fundId: row.fundId,
          headId: row.headId,
          paymentMethodId: row.paymentMethodId,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return row;
    });

    return {
      ok: true,
      data: {
        intentId: updatedIntent.id,
        intent: updatedIntent,
        paymentID: createRes.paymentID,
        bkashURL: createRes.bkashURL,
      },
    };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.create',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

export const bkashWebhookPayloadSchema = z
  .object({
    paymentID: z
      .string()
      .transform(trimText)
      .refine((v) => v.length >= 1 && v.length <= 128, 'invalid')
      .optional(),
    intentId: optionalNullableId,
    trxID: optionalNullableId,
    transactionStatus: optionalNullableId,
  })
  .refine((v) => Boolean(v.paymentID || v.intentId), { message: 'required', path: ['paymentID'] });

export interface ConfirmBkashPaymentInput {
  intentId?: string;
  paymentID?: string;
  /** Authenticated tenant context when invoked from a user callback; omitted for webhook calls. */
  ctx?: Ctx;
  /** Authenticated donor portal scope when invoked from donor return URL. */
  donorScope?: {
    tenantId: string;
    donorId: string;
  };
  /** Hint status from bKash redirect query param (`success | cancel | failure`); never trusted without gateway query. */
  hintStatus?: 'success' | 'cancel' | 'failure';
  /** Raw webhook body and HMAC signature header when invoked from `/api/webhooks/bkash`. */
  webhook?: {
    rawBody: string | Buffer;
    signatureHeader: string | null | undefined;
  };
}

export interface ConfirmBkashPaymentOpts {
  gateway?: BkashGatewayAdapter;
  webhookSecret?: string;
  encryptionKey?: string | Buffer;
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface ConfirmBkashPaymentResultData {
  intent: PaymentIntentRow;
  entry: JournalEntryRow | null;
  receipt: ReceiptRow | null;
  feeEntry: JournalEntryRow | null;
  replay: boolean;
}

async function loadExistingPaidDetails(
  deps: TenantDbDeps,
  intent: PaymentIntentRow,
): Promise<{ entry: JournalEntryRow | null; receipt: ReceiptRow | null }> {
  if (!intent.entryId) return { entry: null, receipt: null };
  const sysCtx = await resolveTenantSystemCtx(deps.db, intent.tenantId);
  if (!sysCtx) return { entry: null, receipt: null };
  const tdb = createTenantDb(sysCtx, deps);
  const entry = await tdb.get(tables.journalEntries, intent.entryId);
  const [receipt] = entry
    ? await tdb.select(tables.receipts, eq(tables.receipts.entryId, entry.id))
    : [];
  return { entry, receipt: receipt ?? null };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface ProviderConfirmationRecord {
  paymentID: string;
  trxID: string;
  amountPoisha: number;
  feePoisha: number;
  confirmedAt: string;
}

function readProviderConfirmation(rawPayload: unknown): ProviderConfirmationRecord | null {
  if (!isPlainRecord(rawPayload) || !isPlainRecord(rawPayload.providerConfirmation)) return null;
  const pc = rawPayload.providerConfirmation;
  if (
    typeof pc.paymentID !== 'string' ||
    typeof pc.trxID !== 'string' ||
    typeof pc.amountPoisha !== 'number' ||
    typeof pc.feePoisha !== 'number' ||
    typeof pc.confirmedAt !== 'string'
  ) {
    return null;
  }
  return {
    paymentID: pc.paymentID,
    trxID: pc.trxID,
    amountPoisha: pc.amountPoisha,
    feePoisha: pc.feePoisha,
    confirmedAt: pc.confirmedAt,
  };
}

function mapTerminalGatewayStatus(status: string): 'cancelled' | 'expired' | 'failed' | null {
  const norm = status.trim().toLowerCase();
  if (norm === 'cancelled' || norm === 'canceled') return 'cancelled';
  if (norm === 'expired') return 'expired';
  if (norm === 'failed') return 'failed';
  return null;
}

/**
 * Confirms a bKash payment for an authenticated staff callback (`ctx`), donor return (`donorScope`),
 * or a signed webhook (`webhook`).
 * - Webhooks ALWAYS verify HMAC-SHA256 signature via `verifyBkashWebhookSignature` first (`PAYMENT_SIGNATURE_INVALID`).
 * - Redirect/callback params are NEVER trusted alone: server-side `executePayment` + `queryPayment` (or `queryPayment`
 *   when already provider-confirmed or cancelled) are ALWAYS called to verify `trxID`, `transactionStatus === 'Completed'`,
 *   and exact `amount`.
 * - If provider confirmation succeeds but local ledger posting fails (e.g. `PERIOD_LOCKED`), persists `providerTxnId`
 *   and `providerConfirmation` on the still-pending intent so an operator can retry posting without double-charging.
 * - Replayed or out-of-order calls on an already-paid/reconciled intent are strict no-ops (`replay: true`).
 */
export async function confirmBkashPayment(
  deps: TenantDbDeps,
  input: ConfirmBkashPaymentInput,
  opts: ConfirmBkashPaymentOpts = {},
): Promise<ActionResult<ConfirmBkashPaymentResultData>> {
  const now = opts.now ?? new Date();
  const gateway = opts.gateway ?? bkashHttpAdapter;
  const intentId = input.intentId ? trimText(input.intentId) : undefined;
  const paymentIDArg = input.paymentID ? trimText(input.paymentID) : undefined;

  if (!intentId && !paymentIDArg) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: { paymentID: ['required'] } };
  }
  if (!input.webhook && !input.ctx && !input.donorScope) {
    return { ok: false, code: 'PAYMENT_SIGNATURE_INVALID' };
  }

  const globalWebhookSecret = opts.webhookSecret ?? process.env.BKASH_WEBHOOK_SECRET;

  if (input.webhook) {
    if (!input.webhook.signatureHeader || input.webhook.signatureHeader.trim().length === 0) {
      return { ok: false, code: 'PAYMENT_SIGNATURE_INVALID' };
    }
  }

  try {
    const found = await findBkashIntentForConfirm(deps.db, { intentId, paymentID: paymentIDArg });

    if (!found) {
      if (input.webhook) {
        if (
          !globalWebhookSecret ||
          !verifyBkashWebhookSignature({
            rawBody: input.webhook.rawBody,
            signatureHeader: input.webhook.signatureHeader,
            secret: globalWebhookSecret,
          })
        ) {
          return { ok: false, code: 'PAYMENT_SIGNATURE_INVALID' };
        }
      }
      return { ok: false, code: 'NOT_FOUND' };
    }

    if (input.ctx) {
      if (found.intent.tenantId !== input.ctx.tenant.id) {
        return { ok: false, code: 'NOT_FOUND' };
      }
      assertWritable(input.ctx);
    }

    if (input.donorScope) {
      if (
        found.intent.tenantId !== input.donorScope.tenantId ||
        found.intent.donorId !== input.donorScope.donorId
      ) {
        return { ok: false, code: 'NOT_FOUND' };
      }
    }

    const config = decryptProviderConfig(found.paymentMethod.configEncrypted, opts.encryptionKey);

    if (input.webhook) {
      const secret = config?.webhookSecret ?? globalWebhookSecret;
      if (
        !verifyBkashWebhookSignature({
          rawBody: input.webhook.rawBody,
          signatureHeader: input.webhook.signatureHeader,
          secret,
        })
      ) {
        return { ok: false, code: 'PAYMENT_SIGNATURE_INVALID' };
      }
    }

    // Strict replay / out-of-order check BEFORE hitting gateway APIs.
    if (
      found.intent.entryId !== null ||
      found.intent.status === 'paid' ||
      found.intent.status === 'reconciled'
    ) {
      const existing = await loadExistingPaidDetails(deps, found.intent);
      return {
        ok: true,
        data: {
          intent: found.intent,
          entry: existing.entry,
          receipt: existing.receipt,
          feeEntry: null,
          replay: true,
        },
      };
    }

    if (found.tenantStatus !== 'active') {
      return { ok: false, code: 'TENANT_SUSPENDED' };
    }

    if (
      found.intent.status === 'failed' ||
      found.intent.status === 'cancelled' ||
      found.intent.status === 'expired'
    ) {
      return { ok: false, code: 'PAYMENT_NOT_COMPLETED' };
    }

    const paymentID = found.intent.providerRef ?? paymentIDArg;
    if (!paymentID) {
      return { ok: false, code: 'INVALID_INPUT', fieldErrors: { paymentID: ['required'] } };
    }

    const existingConfirmation = readProviderConfirmation(found.intent.rawPayload);

    // Server-side gateway verification:
    // - Case A: already has providerTxnId while still pending (recovery retry) -> queryPayment only.
    // - Case B: cancel/failure hint without prior providerTxnId -> queryPayment only.
    // - Case C: executePayment + queryPayment (falling back to queryPayment if execute throws BkashGatewayError).
    let execRes: BkashGatewayPaymentStatus | null = null;
    let queryRes: BkashGatewayPaymentStatus;
    try {
      if (found.intent.providerTxnId) {
        queryRes = await gateway.queryPayment({ paymentID, config });
      } else if (input.hintStatus === 'cancel' || input.hintStatus === 'failure') {
        queryRes = await gateway.queryPayment({ paymentID, config });
      } else {
        try {
          execRes = await gateway.executePayment({ paymentID, config });
        } catch (execErr) {
          if (!(execErr instanceof BkashGatewayError)) throw execErr;
        }
        queryRes = await gateway.queryPayment({ paymentID, config });
      }
    } catch (err) {
      if (err instanceof BkashGatewayError) {
        return { ok: false, code: err.code };
      }
      return { ok: false, code: 'PAYMENT_GATEWAY_ERROR' };
    }

    if ((execRes && execRes.transactionStatus !== 'Completed') || queryRes.transactionStatus !== 'Completed') {
      const terminal =
        mapTerminalGatewayStatus(queryRes.transactionStatus) ??
        (execRes ? mapTerminalGatewayStatus(execRes.transactionStatus) : null);
      if (terminal) {
        await runSystemTenantLedgerWrite(deps, found.intent.tenantId, async (w, sysCtx) => {
          const latest = await w.require(tables.paymentIntents, found.intent.id);
          if (latest.entryId !== null || latest.status === 'paid' || latest.status === 'reconciled') {
            return;
          }
          await w.update(tables.paymentIntents, latest.id, {
            status: terminal,
            rawPayload: sanitizeGatewayPayload(
              queryRes.raw ?? execRes?.raw ?? { transactionStatus: queryRes.transactionStatus },
            ),
            updatedAt: now,
          });
          await audit(w, input.ctx ?? sysCtx, {
            action: `payment_intent.${terminal}`,
            entityType: 'payment_intent',
            entityId: latest.id,
            before: { status: latest.status },
            after: { status: terminal, paymentID },
            ipAddress: opts.ipAddress ?? null,
            userAgent: opts.userAgent ?? null,
          });
        });
      }
      return { ok: false, code: 'PAYMENT_NOT_COMPLETED' };
    }

    const trxID = queryRes.trxID?.trim() ?? '';
    if (trxID.length === 0 || (execRes?.trxID && execRes.trxID.trim() !== trxID)) {
      return { ok: false, code: 'PAYMENT_NOT_COMPLETED' };
    }

    if (
      queryRes.amountPoisha !== found.intent.amount ||
      (execRes && execRes.amountPoisha !== found.intent.amount)
    ) {
      await runSystemTenantLedgerWrite(deps, found.intent.tenantId, async (w, sysCtx) => {
        const latest = await w.require(tables.paymentIntents, found.intent.id);
        if (latest.entryId !== null || latest.status === 'paid' || latest.status === 'reconciled') {
          return;
        }
        await w.update(tables.paymentIntents, latest.id, {
          status: 'failed',
          rawPayload: sanitizeGatewayPayload(queryRes.raw ?? { expected: latest.amount, got: queryRes.amountPoisha }),
          updatedAt: now,
        });
        await audit(w, input.ctx ?? sysCtx, {
          action: 'payment_intent.amount_mismatch',
          entityType: 'payment_intent',
          entityId: latest.id,
          before: { status: latest.status, amount: latest.amount },
          after: {
            status: 'failed',
            execAmount: execRes?.amountPoisha ?? null,
            queryAmount: queryRes.amountPoisha,
          },
          ipAddress: opts.ipAddress ?? null,
          userAgent: opts.userAgent ?? null,
        });
      });
      return { ok: false, code: 'PAYMENT_AMOUNT_MISMATCH' };
    }

    const rawFee = queryRes.feePoisha || execRes?.feePoisha || existingConfirmation?.feePoisha || 0;
    const feePoisha = rawFee;
    if (!Number.isSafeInteger(feePoisha) || feePoisha < 0) {
      return { ok: false, code: 'PAYMENT_GATEWAY_ERROR' };
    }

    let data: ConfirmBkashPaymentResultData;
    try {
      data = await runSystemTenantLedgerWrite(
        deps,
        found.intent.tenantId,
        async (w, sysCtx): Promise<ConfirmBkashPaymentResultData> => {
          const intent = await w.require(tables.paymentIntents, found.intent.id);

          // Re-check inside serialized write lock in case a concurrent request settled this intent.
          if (
            intent.entryId !== null ||
            intent.status === 'paid' ||
            intent.status === 'reconciled'
          ) {
            const entry = intent.entryId ? await w.get(tables.journalEntries, intent.entryId) : null;
            const [receipt] = entry ? await w.select(tables.receipts, eq(tables.receipts.entryId, entry.id)) : [];
            return { intent, entry, receipt: receipt ?? null, feeEntry: null, replay: true };
          }

          const [sameTenantDup] = await w.select(
            tables.paymentIntents,
            and(eq(tables.paymentIntents.provider, 'bkash'), eq(tables.paymentIntents.providerTxnId, trxID)),
          );
          if (sameTenantDup && sameTenantDup.id !== intent.id) {
            throw new LedgerError('PAYMENT_DUPLICATE_TXN');
          }

          const entryDate = todayDhaka(now);
          const postingCtx = input.ctx ?? sysCtx;
          const feePostingCtx =
            input.ctx && can(input.ctx, 'donor.manage') ? input.ctx : sysCtx;

          const incomePost = await postEntryTx(
            w,
            postingCtx,
            {
              type: 'income',
              fundId: intent.fundId,
              headId: intent.headId,
              subtypeId: intent.subtypeId,
              paymentMethodId: intent.paymentMethodId,
              amount: intent.amount,
              entryDate,
              donorId: intent.donorId,
              payerName: null,
              memo: `bKash ${trxID}`,
              idempotencyKey: `pi:${intent.id}`,
              attachments: [],
            },
            { now, ipAddress: opts.ipAddress ?? null, userAgent: opts.userAgent ?? null },
          );

          let feeEntry: JournalEntryRow | null = null;
          if (feePoisha > 0) {
            const [gatewayFeeHead] = await w.select(
              tables.heads,
              and(eq(tables.heads.code, 'GATEWAY_FEE'), eq(tables.heads.kind, 'expense'), eq(tables.heads.isActive, true)),
            );
            if (!gatewayFeeHead) {
              throw new LedgerError('NOT_FOUND');
            }
            const feePost = await postEntryTx(
              w,
              feePostingCtx,
              {
                type: 'expense',
                fundId: intent.fundId,
                headId: gatewayFeeHead.id,
                subtypeId: null,
                paymentMethodId: intent.paymentMethodId,
                amount: feePoisha,
                entryDate,
                memo: `bKash fee ${trxID}`,
                idempotencyKey: `pi-fee:${intent.id}`,
                attachments: [],
              },
              {
                now,
                ipAddress: opts.ipAddress ?? null,
                userAgent: opts.userAgent ?? null,
                allowSystemHead: true,
              },
            );
            feeEntry = feePost.entry;
          }

          const updated = await w.update(tables.paymentIntents, intent.id, {
            status: 'paid',
            providerRef: paymentID,
            providerTxnId: trxID,
            entryId: incomePost.entry.id,
            reconciledBy: input.ctx?.user.id ?? null,
            rawPayload: sanitizeGatewayPayload(queryRes.raw ?? { paymentID, trxID, transactionStatus: 'Completed' }),
            updatedAt: now,
          });
          if (!updated) throw new LedgerError('NOT_FOUND');

          await audit(w, postingCtx, {
            action: 'payment_intent.paid',
            entityType: 'payment_intent',
            entityId: updated.id,
            before: { status: intent.status },
            after: {
              status: 'paid',
              provider: 'bkash',
              providerRef: paymentID,
              providerTxnId: trxID,
              entryId: incomePost.entry.id,
              feeEntryId: feeEntry?.id ?? null,
              amount: updated.amount,
              feePoisha,
              receiptNo: incomePost.receipt?.receiptNo ?? null,
            },
            ipAddress: opts.ipAddress ?? null,
            userAgent: opts.userAgent ?? null,
          });

          return {
            intent: updated,
            entry: incomePost.entry,
            receipt: incomePost.receipt,
            feeEntry,
            replay: false,
          };
        },
      );
    } catch (postErr) {
      const mappedPost = mapLedgerError(postErr);
      if (mappedPost.code !== 'PAYMENT_DUPLICATE_TXN') {
        try {
          await runSystemTenantLedgerWrite(deps, found.intent.tenantId, async (w, sysCtx) => {
            const latest = await w.require(tables.paymentIntents, found.intent.id);
            if (latest.entryId !== null || latest.status !== 'pending') return;
            const [dup] = await w.select(
              tables.paymentIntents,
              and(eq(tables.paymentIntents.provider, 'bkash'), eq(tables.paymentIntents.providerTxnId, trxID)),
            );
            if (dup && dup.id !== latest.id) return;

            const existingRaw = isPlainRecord(latest.rawPayload) ? latest.rawPayload : {};
            await w.update(tables.paymentIntents, latest.id, {
              providerRef: paymentID,
              providerTxnId: trxID,
              rawPayload: sanitizeGatewayPayload({
                ...existingRaw,
                providerConfirmation: {
                  paymentID,
                  trxID,
                  amountPoisha: queryRes.amountPoisha,
                  feePoisha,
                  confirmedAt: now.toISOString(),
                },
                lastPostError: mappedPost.code,
                lastPostFailedAt: now.toISOString(),
              }),
              updatedAt: now,
            });
            await audit(w, input.ctx ?? sysCtx, {
              action: 'payment_intent.post_failed',
              entityType: 'payment_intent',
              entityId: latest.id,
              before: { status: latest.status },
              after: { trxID, errorCode: mappedPost.code },
              ipAddress: opts.ipAddress ?? null,
              userAgent: opts.userAgent ?? null,
            });
          });
        } catch {
          // Best-effort persistence of providerConfirmation; original ledger error must surface.
        }
      }
      return mappedPost;
    }

    return { ok: true, data };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.confirm',
        intentId: intentId ?? null,
        paymentID: paymentIDArg ?? null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Handles an incoming `POST /api/webhooks/bkash` request.
 * Reads raw body, enforces signature header presence and JSON payload schema,
 * runs `confirmBkashPayment`, and returns minimal responses with zero internal error leakage.
 */
export async function handleBkashWebhook(
  req: Request,
  deps: TenantDbDeps,
  opts: ConfirmBkashPaymentOpts = {},
): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return Response.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  }

  const signatureHeader = req.headers.get('x-bkash-signature') ?? req.headers.get('x-signature');
  if (!signatureHeader || signatureHeader.trim().length === 0) {
    return Response.json({ ok: false, code: 'PAYMENT_SIGNATURE_INVALID' }, { status: 401 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  }

  const payload = bkashWebhookPayloadSchema.safeParse(parsedJson);
  if (!payload.success) {
    return Response.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  }

  const ipAddress = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
  const userAgent = req.headers.get('user-agent');

  const res = await confirmBkashPayment(
    deps,
    {
      paymentID: payload.data.paymentID,
      intentId: payload.data.intentId ?? undefined,
      webhook: { rawBody, signatureHeader },
    },
    { ...opts, ipAddress, userAgent },
  );

  if (!res.ok) {
    const status =
      res.code === 'PAYMENT_SIGNATURE_INVALID'
        ? 401
        : res.code === 'INVALID_INPUT'
          ? 400
          : res.code === 'NOT_FOUND'
            ? 404
            : res.code === 'PAYMENT_DUPLICATE_TXN'
              ? 409
              : res.code === 'PAYMENT_GATEWAY_ERROR'
                ? 502
                : res.code === 'SERVER_ERROR'
                  ? 500
                  : 422;
    return Response.json({ ok: false, code: res.code }, { status });
  }

  return Response.json({ ok: true, replay: res.data.replay }, { status: 200 });
}
