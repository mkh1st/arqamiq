import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  isDonorSessionActive,
  loadDonorBkashCheckoutRecords,
  runSystemTenantLedgerWrite,
  tables,
  type Db,
  type TenantDbDeps,
} from '@/db/repo';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { LedgerError, mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { poishaAmountSchema } from '@/server/ledger/schemas';
import {
  bkashHttpAdapter,
  BkashGatewayError,
  decryptProviderConfig,
  readBkashMerchantMeta,
  sanitizeGatewayPayload,
  type BkashCreatePaymentResult,
  type BkashGatewayAdapter,
} from './bkash';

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

export const donorBkashCheckoutSchema = z.object({
  paymentMethodId: requiredId,
  fundId: requiredId,
  headId: requiredId,
  subtypeId: optionalNullableId,
  pledgeId: optionalNullableId,
  amount: poishaAmountSchema,
  locale: z.enum(['bn', 'en']).default('bn'),
});

export interface DonorBkashMethodDto {
  id: string;
  label: string;
  accountNumber: string | null;
  sandbox: boolean;
}

export interface DonorBkashFundDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
}

export interface DonorBkashHeadDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  scope: 'global' | 'fund';
  allowedFundIds: string[];
}

export interface DonorBkashSubtypeDto {
  id: string;
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
}

export interface DonorBkashIntentDto {
  id: string;
  amount: number;
  status: 'created' | 'pending' | 'paid' | 'failed' | 'cancelled' | 'expired' | 'reconciled';
  providerRef: string | null;
  providerTxnId: string | null;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  createdAtIso: string;
  receiptNo: string | null;
  shareToken: string | null;
  recoveryPending: boolean;
  lastPostError: string | null;
}

export interface DonorBkashPortalDataDto {
  methods: DonorBkashMethodDto[];
  funds: DonorBkashFundDto[];
  heads: DonorBkashHeadDto[];
  subtypes: DonorBkashSubtypeDto[];
  intents: DonorBkashIntentDto[];
}

export interface DonorBkashCheckoutSession {
  sessionId: string;
  tenant: { id: string };
  donor: { id: string };
}

export interface DonorBkashCheckoutOpts {
  origin: string;
  gateway?: BkashGatewayAdapter;
  encryptionKey?: string | Buffer;
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface DonorBkashCheckoutResultData {
  intentId: string;
  paymentID: string;
  bkashURL: string;
}

function isLocalHttpHostname(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

/**
 * Validates that a gateway redirect URL is HTTPS (or loopback HTTP only when the merchant's
 * configured `baseUrl` is itself loopback HTTP for local testing).
 */
export function isSafeBkashRedirectUrl(bkashURL: string, configBaseUrl?: string): boolean {
  try {
    const parsed = new URL(bkashURL);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && isLocalHttpHostname(parsed.hostname) && configBaseUrl) {
      const cfg = new URL(configBaseUrl);
      return cfg.protocol === 'http:' && isLocalHttpHostname(cfg.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

function readLastPostError(rawPayload: unknown): string | null {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return null;
  const err = (rawPayload as Record<string, unknown>).lastPostError;
  return typeof err === 'string' && err.trim().length > 0 ? err : null;
}

export async function getDonorBkashPortalData(
  db: Db,
  tenantId: string,
  donorId: string,
  encryptionKey?: string | Buffer,
): Promise<DonorBkashPortalDataDto> {
  const records = await loadDonorBkashCheckoutRecords(db, tenantId, donorId);

  const methods: DonorBkashMethodDto[] = [];
  for (const pm of records.methods) {
    const meta = readBkashMerchantMeta(pm.configEncrypted, encryptionKey);
    if (meta.hasMerchant && meta.checkoutEnabled) {
      methods.push({
        id: pm.id,
        label: pm.label,
        accountNumber: pm.accountNumber,
        sandbox: meta.sandbox,
      });
    }
  }

  const funds: DonorBkashFundDto[] = [...records.funds]
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isDefault: f.isDefault,
    }));

  const headFundMap = new Map<string, string[]>();
  for (const hf of records.headFunds) {
    const arr = headFundMap.get(hf.headId) ?? [];
    arr.push(hf.fundId);
    headFundMap.set(hf.headId, arr);
  }

  const heads: DonorBkashHeadDto[] = [...records.heads]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((h) => ({
      id: h.id,
      code: h.code,
      name: h.name,
      nameBn: h.nameBn,
      scope: h.scope,
      allowedFundIds: headFundMap.get(h.id) ?? [],
    }));

  const allowedHeadSet = new Set(heads.map((h) => h.id));
  const subtypes: DonorBkashSubtypeDto[] = [...records.subtypes]
    .filter((s) => allowedHeadSet.has(s.headId))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((s) => ({
      id: s.id,
      headId: s.headId,
      code: s.code,
      name: s.name,
      nameBn: s.nameBn,
    }));

  const fundById = new Map(records.funds.map((f) => [f.id, f]));
  const headById = new Map(records.heads.map((h) => [h.id, h]));

  const intents: DonorBkashIntentDto[] = records.intents.map((row) => {
    const fund = fundById.get(row.fundId);
    const head = headById.get(row.headId);
    const recoveryPending = row.status === 'pending' && Boolean(row.providerTxnId);
    return {
      id: row.id,
      amount: row.amount,
      status: row.status,
      providerRef: row.providerRef,
      providerTxnId: row.providerTxnId,
      fundName: fund?.name ?? '',
      fundNameBn: fund?.nameBn ?? null,
      headName: head?.name ?? '',
      headNameBn: head?.nameBn ?? null,
      createdAtIso: row.createdAt.toISOString(),
      receiptNo: row.receiptNo ?? null,
      shareToken: row.shareToken ?? null,
      recoveryPending,
      lastPostError: recoveryPending ? readLastPostError(row.rawPayload) : null,
    };
  });

  return { methods, funds, heads, subtypes, intents };
}

/**
 * Initiates a bKash merchant checkout from the authenticated donor portal.
 * Requires explicit admin activation (`checkoutEnabled`) and complete credentials.
 */
export async function createDonorBkashCheckout(
  deps: TenantDbDeps,
  session: DonorBkashCheckoutSession,
  rawInput: unknown,
  opts: DonorBkashCheckoutOpts,
): Promise<ActionResult<DonorBkashCheckoutResultData>> {
  const parsed = donorBkashCheckoutSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }

  let cleanOrigin: string;
  try {
    const parsedOrigin = new URL(opts.origin);
    if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
      return { ok: false, code: 'INVALID_INPUT' };
    }
    cleanOrigin = parsedOrigin.origin;
  } catch {
    return { ok: false, code: 'INVALID_INPUT' };
  }

  const input = parsed.data;
  const now = opts.now ?? new Date();
  const gateway = opts.gateway ?? bkashHttpAdapter;

  try {
    const sessionCheck = await isDonorSessionActive(
      deps.db,
      session.sessionId,
      session.tenant.id,
      session.donor.id,
      now,
    );
    if (!sessionCheck.active) {
      return { ok: false, code: 'FORBIDDEN' };
    }

    const { createdIntent, config } = await runSystemTenantLedgerWrite(
      deps,
      session.tenant.id,
      async (w) => {
        const paymentMethod = await w.require(tables.paymentMethods, input.paymentMethodId);
        if (!paymentMethod.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');
        if (paymentMethod.type !== 'bkash') {
          throw new LedgerError('INVALID_INPUT', { paymentMethodId: ['invalid'] });
        }

        const meta = readBkashMerchantMeta(paymentMethod.configEncrypted, opts.encryptionKey);
        if (!meta.hasMerchant || !meta.checkoutEnabled) {
          throw new LedgerError('PAYMENT_CONFIG_ERROR');
        }
        const decryptedConfig = decryptProviderConfig(paymentMethod.configEncrypted, opts.encryptionKey);
        if (
          !decryptedConfig?.appKey ||
          !decryptedConfig.appSecret ||
          !decryptedConfig.username ||
          !decryptedConfig.password
        ) {
          throw new LedgerError('PAYMENT_CONFIG_ERROR');
        }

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

        if (input.pledgeId) {
          const pledge = await w.require(tables.pledges, input.pledgeId);
          if (pledge.donorId !== session.donor.id) throw new LedgerError('NOT_FOUND');
          if (pledge.status !== 'active') throw new LedgerError('PLEDGE_NOT_ACTIVE');
          if (pledge.fundId !== fund.id || pledge.headId !== head.id) {
            throw new LedgerError('PLEDGE_FUND_HEAD_MISMATCH');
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
          donorId: session.donor.id,
          pledgeId: input.pledgeId,
          payerMobile: sessionCheck.donorMobile,
          status: 'created',
          rawPayload: { source: 'donor_portal' },
          entryId: null,
          reconciledBy: null,
          createdAt: now,
          updatedAt: now,
        });

        return { createdIntent: row, config: decryptedConfig };
      },
    );

    const callbackURL = `${cleanOrigin}/${input.locale}/d/bkash/return?intentId=${createdIntent.id}`;

    let createRes: BkashCreatePaymentResult;
    try {
      createRes = await gateway.createPayment({
        intentId: createdIntent.id,
        amount: createdIntent.amount,
        currency: 'BDT',
        callbackURL,
        payerReference: createdIntent.payerMobile ?? createdIntent.id,
        merchantInvoiceNumber: createdIntent.id,
        config,
      });
      if (!isSafeBkashRedirectUrl(createRes.bkashURL, config.baseUrl)) {
        throw new BkashGatewayError('PAYMENT_GATEWAY_ERROR', 'Unsafe bKash redirect URL');
      }
    } catch (err) {
      await runSystemTenantLedgerWrite(deps, session.tenant.id, async (w, sysCtx) => {
        await w.update(tables.paymentIntents, createdIntent.id, {
          status: 'failed',
          rawPayload: sanitizeGatewayPayload({
            source: 'donor_portal',
            stage: 'create',
            error: err instanceof Error ? err.message : 'gateway_error',
          }),
          updatedAt: now,
        });
        await audit(w, sysCtx, {
          action: 'payment_intent.fail',
          entityType: 'payment_intent',
          entityId: createdIntent.id,
          before: { status: 'created' },
          after: { status: 'failed', stage: 'create', donorId: session.donor.id },
          ipAddress: opts.ipAddress ?? null,
          userAgent: opts.userAgent ?? null,
        });
      });
      if (err instanceof BkashGatewayError) {
        return { ok: false, code: err.code };
      }
      return { ok: false, code: 'PAYMENT_GATEWAY_ERROR' };
    }

    const updatedIntent = await runSystemTenantLedgerWrite(deps, session.tenant.id, async (w, sysCtx) => {
      const row = await w.update(tables.paymentIntents, createdIntent.id, {
        status: 'pending',
        providerRef: createRes.paymentID,
        rawPayload: sanitizeGatewayPayload({
          source: 'donor_portal',
          create: createRes.raw ?? { paymentID: createRes.paymentID },
        }),
        updatedAt: now,
      });
      if (!row) throw new LedgerError('NOT_FOUND');

      await audit(w, sysCtx, {
        action: 'payment_intent.create',
        entityType: 'payment_intent',
        entityId: row.id,
        before: { status: 'created' },
        after: {
          status: 'pending',
          source: 'donor_portal',
          donorId: session.donor.id,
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
        paymentID: createRes.paymentID,
        bkashURL: createRes.bkashURL,
      },
    };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'donor.bkash.checkout',
        tenantId: session.tenant.id,
        donorId: session.donor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}
