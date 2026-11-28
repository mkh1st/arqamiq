import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  createDonorSessionTx,
  deleteDonorSessionByTokenHash,
  findActiveDonorByCode,
  findActiveTenantBySlugOrAlias,
  findDonorSessionByTokenHash,
  loadDonorPortalRecords,
  recordDonorPinFailure,
  type Db,
  type DonorPortalTenantRow,
  type TenantDbDeps,
} from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import { displayName } from '@/lib/display-name';
import { normalizeDigits } from '@/lib/money';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { hitLimit, limitKey, type Rule } from '@/server/auth/limiter';
import {
  currentPeriodFor,
  getIntlMonthLabels,
  nextPeriod,
  type MatrixCellStatus,
  type PledgeFrequency,
  type PledgeStatus,
} from '@/server/ledger/pledge';
import { buildBanglaQrDisplays, type BanglaQrDisplayDto } from '@/server/payments/banglaqr';
import { hashDonorPin, verifyDonorPin } from './pin';

export const DONOR_SESSION_COOKIE = 'aq.donor_session';
export const DONOR_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DONOR_LOGIN_MAX_ATTEMPTS = 5;
export const DONOR_PIN_LOCK_MS = 15 * 60 * 1000;
export const DONOR_LOGIN_IP_LIMIT: Rule = { max: 30, windowSec: 15 * 60 };

const MIN_PLEDGE_YEAR = 2000;
const MAX_PLEDGE_YEAR = 2100;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const DONOR_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,23}$/;
const PIN_RE = /^\d{6}$/;

let cachedDummyPinHash: string | null = null;
function getDummyPinHash(): string {
  if (!cachedDummyPinHash) {
    cachedDummyPinHash = hashDonorPin('000000');
  }
  return cachedDummyPinHash;
}

export function hashDonorSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function clientIp(headers: Headers): string {
  const first = (headers.get('x-forwarded-for') ?? headers.get('x-real-ip') ?? '').split(',')[0]?.trim() ?? '';
  return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : 'unknown';
}

export const donorSignInSchema = z.object({
  slug: z
    .string()
    .transform((v) => trimText(v).toLowerCase())
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => SLUG_RE.test(v), 'invalidSlug'),
  donorCode: z
    .string()
    .transform((v) => normalizeDigits(trimText(v)).toUpperCase())
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => DONOR_CODE_RE.test(v), 'invalidCode'),
  pin: z
    .string()
    .transform((v) => normalizeDigits(trimText(v)))
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => PIN_RE.test(v), 'invalidPin'),
});

export interface DonorPortalSession {
  sessionId: string;
  expiresAt: Date;
  donor: {
    id: string;
    tenantId: string;
    donorCode: string;
    name: string;
    nameBn: string | null;
  };
  tenant: DonorPortalTenantRow;
}

export type DonorSignInResult =
  | {
      ok: true;
      token: string;
      expiresAt: Date;
      session: DonorPortalSession;
    }
  | { ok: false; code: 'INVALID_INPUT'; fieldErrors: Record<string, string[]> }
  | { ok: false; code: 'INVALID_CREDENTIALS' | 'SERVER_ERROR' }
  | { ok: false; code: 'LOCKED' | 'RATE_LIMITED'; retryAfterSec: number };

export interface DonorSignInDeps {
  db: Db;
  client: TenantDbDeps['client'];
  secret: string;
  headers: Headers;
  now?: () => Date;
  ipLimit?: Rule;
  replaceToken?: string | null;
}

function zodFieldErrors(err: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : '_root';
    out[key] = out[key] ?? [];
    out[key]!.push(issue.message);
  }
  return out;
}

/**
 * Authenticates a donor using `(institution slug, donorCode, 6-digit PIN)`.
 * Enforces per-IP rate limiting (30 / 15 min) and per-donor lockout (5 failures -> 15 min),
 * resets failure counters on success, creates a `donor_sessions` row, and audits without ever logging PINs.
 */
export async function donorSignIn(
  deps: DonorSignInDeps,
  rawInput: unknown,
): Promise<DonorSignInResult> {
  const now = deps.now ? deps.now() : new Date();
  const ip = clientIp(deps.headers);
  const userAgent = deps.headers.get('user-agent')?.slice(0, 200) ?? null;

  try {
    const ipHit = await hitLimit(
      deps.db,
      limitKey(deps.secret, 'donor:login:ip', ip),
      deps.ipLimit ?? DONOR_LOGIN_IP_LIMIT,
      now.getTime(),
    );
    if (!ipHit.allowed) {
      return { ok: false, code: 'RATE_LIMITED', retryAfterSec: ipHit.retryAfterSec };
    }

    const parsed = donorSignInSchema.safeParse(rawInput);
    if (!parsed.success) {
      return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
    }

    const { slug, donorCode, pin } = parsed.data;
    const tenant = await findActiveTenantBySlugOrAlias(deps.db, slug);
    if (!tenant) {
      verifyDonorPin('000000', getDummyPinHash());
      return { ok: false, code: 'INVALID_CREDENTIALS' };
    }

    const donor = await findActiveDonorByCode(deps.db, tenant.id, donorCode);
    if (!donor || !donor.pinHash) {
      verifyDonorPin('000000', getDummyPinHash());
      return { ok: false, code: 'INVALID_CREDENTIALS' };
    }

    if (donor.pinLockedUntil && donor.pinLockedUntil.getTime() > now.getTime()) {
      const retryAfterSec = Math.max(1, Math.ceil((donor.pinLockedUntil.getTime() - now.getTime()) / 1000));
      return { ok: false, code: 'LOCKED', retryAfterSec };
    }

    const pinValid = verifyDonorPin(pin, donor.pinHash);
    if (!pinValid) {
      const failure = await recordDonorPinFailure(deps.client, {
        tenantId: tenant.id,
        donorId: donor.id,
        now,
        maxAttempts: DONOR_LOGIN_MAX_ATTEMPTS,
        lockDurationMs: DONOR_PIN_LOCK_MS,
        ipAddress: ip === 'unknown' ? null : ip,
        userAgent,
      });
      if (failure.locked && failure.lockedUntil) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((failure.lockedUntil.getTime() - now.getTime()) / 1000),
        );
        return { ok: false, code: 'LOCKED', retryAfterSec };
      }
      return { ok: false, code: 'INVALID_CREDENTIALS' };
    }

    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashDonorSessionToken(token);
    const expiresAt = new Date(now.getTime() + DONOR_SESSION_TTL_MS);
    const sessionId = ulid();
    const replaceTokenHash =
      deps.replaceToken && deps.replaceToken.length >= 16
        ? hashDonorSessionToken(deps.replaceToken)
        : null;

    await createDonorSessionTx(deps.client, {
      sessionId,
      tenantId: tenant.id,
      donorId: donor.id,
      donorCode: donor.donorCode,
      tokenHash,
      expiresAt,
      now,
      replaceTokenHash,
      ipAddress: ip === 'unknown' ? null : ip,
      userAgent,
    });

    return {
      ok: true,
      token,
      expiresAt,
      session: {
        sessionId,
        expiresAt,
        donor: {
          id: donor.id,
          tenantId: tenant.id,
          donorCode: donor.donorCode,
          name: donor.name,
          nameBn: donor.nameBn,
        },
        tenant,
      },
    };
  } catch (err) {
    console.error({
      action: 'donor.portal.signIn',
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, code: 'SERVER_ERROR' };
  }
}

/**
 * Resolves a donor portal session strictly from the `aq.donor_session` token.
 * Returns null for missing, expired, malformed, or inactive donor tokens.
 */
export async function getDonorPortalSession(
  deps: { db: Db },
  token: string | null | undefined,
  now: Date = new Date(),
): Promise<DonorPortalSession | null> {
  if (!token || typeof token !== 'string' || token.length < 16 || token.length > 256) {
    return null;
  }
  const row = await findDonorSessionByTokenHash(deps.db, hashDonorSessionToken(token), now);
  if (!row) return null;
  return Object.freeze({
    sessionId: row.sessionId,
    expiresAt: row.expiresAt,
    donor: Object.freeze({ ...row.donor }),
    tenant: Object.freeze({ ...row.tenant }),
  });
}

export async function donorSignOut(
  deps: { client: TenantDbDeps['client'] },
  token: string | null | undefined,
): Promise<void> {
  if (!token || typeof token !== 'string' || token.length < 16 || token.length > 256) {
    return;
  }
  await deleteDonorSessionByTokenHash(deps.client, hashDonorSessionToken(token));
}

export interface DonorPortalMatrixCellDto {
  period: string;
  shortLabel: string;
  longLabel: string;
  dueAmount: number;
  paidAmount: number;
  status: MatrixCellStatus;
}

export interface DonorPortalPledgeDto {
  id: string;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  frequency: PledgeFrequency;
  amount: number;
  startPeriod: string;
  endPeriod: string | null;
  status: PledgeStatus;
  arrearsCount: number;
  arrearsAmount: number;
  totalPaid: number;
  cells: DonorPortalMatrixCellDto[];
}

export interface DonorPortalGoodsDto {
  description: string;
  quantityMilli: number;
  unitName: string;
  unitNameBn: string;
  isValued: boolean;
}

export interface DonorPortalDonationDto {
  entryId: string;
  type: 'income' | 'goods_receipt';
  entryDate: string;
  postedAtIso: string;
  amount: number;
  isInKind: boolean;
  isVoided: boolean;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  paymentMethodLabel: string | null;
  receiptNo: string | null;
  shareToken: string | null;
  goods: DonorPortalGoodsDto | null;
}

export interface DonorPortalDataDto {
  year: number;
  currentYear: number;
  institution: DonorPortalTenantRow;
  donor: {
    donorCode: string;
    name: string;
    nameBn: string | null;
  };
  summary: {
    totalDonatedPoisha: number;
    donationCount: number;
    activePledgeCount: number;
    arrearsCount: number;
    arrearsAmount: number;
  };
  monthLabels: { month: string; period: string; shortLabel: string; longLabel: string }[];
  pledges: DonorPortalPledgeDto[];
  donations: DonorPortalDonationDto[];
  banglaQrMethods: BanglaQrDisplayDto[];
}

function statusRank(s: PledgeStatus): number {
  return s === 'active' ? 0 : s === 'paused' ? 1 : s === 'completed' ? 2 : 3;
}

/**
 * Loads the authenticated donor's institution profile, pledge matrix for `year`,
 * and posted donation history + receipts. Strictly scoped to `session.donor.id` AND `session.donor.tenantId`.
 */
export async function getDonorPortalData(
  deps: { db: Db },
  session: DonorPortalSession,
  opts: { year?: number; locale?: 'bn' | 'en' } = {},
  now: Date = new Date(),
): Promise<DonorPortalDataDto> {
  const tenantId = session.donor.tenantId;
  const donorId = session.donor.id;
  const today = todayDhaka(now);
  const currentYear = Number(today.slice(0, 4));
  const year =
    typeof opts.year === 'number' &&
    Number.isInteger(opts.year) &&
    opts.year >= MIN_PLEDGE_YEAR &&
    opts.year <= MAX_PLEDGE_YEAR
      ? opts.year
      : currentYear;
  const locale = opts.locale ?? 'bn';
  const currentPeriodMonthly = currentPeriodFor('monthly', today);
  const currentPeriodYearly = currentPeriodFor('yearly', today);
  const monthLabels = getIntlMonthLabels(year, locale);
  const yearStr = String(year).padStart(4, '0');
  const yearLabelFmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-BD' : 'bn-BD', {
    year: 'numeric',
    timeZone: 'UTC',
  });
  const formattedYearLabel = yearLabelFmt.format(new Date(Date.UTC(year, 0, 1)));

  const records = await loadDonorPortalRecords(deps.db, { tenantId, donorId });

  const fundMap = new Map(records.funds.map((f) => [f.id, f]));
  const headMap = new Map(records.heads.map((h) => [h.id, h]));
  const subtypeMap = new Map(records.subtypes.map((s) => [s.id, s]));
  const pmMap = new Map(records.paymentMethods.map((pm) => [pm.id, pm]));
  const receiptByEntryId = new Map(records.receipts.map((r) => [r.entryId, r]));
  const goodsByEntryId = new Map(records.goodsItems.map((g) => [g.receiptEntryId, g]));
  const reversedEntryIds = new Set(
    records.reversals.map((r) => r.reversesEntryId).filter((id): id is string => Boolean(id)),
  );

  const periodsByPledge = new Map<string, (typeof records.periods)[number][]>();
  for (const pp of records.periods) {
    const arr = periodsByPledge.get(pp.pledgeId) ?? [];
    arr.push(pp);
    periodsByPledge.set(pp.pledgeId, arr);
  }

  let totalArrearsCount = 0;
  let totalArrearsAmount = 0;
  let activePledgeCount = 0;

  const pledges: DonorPortalPledgeDto[] = [...records.pledges]
    .sort(
      (a, b) =>
        statusRank(a.status) - statusRank(b.status) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.id.localeCompare(a.id),
    )
    .map((pl) => {
      if (pl.status === 'active') activePledgeCount++;
      const fund = fundMap.get(pl.fundId);
      const head = headMap.get(pl.headId);
      const subtype = pl.subtypeId ? subtypeMap.get(pl.subtypeId) : undefined;
      const curPeriod = pl.frequency === 'monthly' ? currentPeriodMonthly : currentPeriodYearly;
      const plPeriods = (periodsByPledge.get(pl.id) ?? []).sort((a, b) =>
        a.period.localeCompare(b.period),
      );
      const byPeriodStr = new Map(plPeriods.map((p) => [p.period, p]));

      const targetPeriods =
        pl.frequency === 'monthly'
          ? monthLabels.map((m) => ({ period: m.period, shortLabel: m.shortLabel, longLabel: m.longLabel }))
          : [{ period: yearStr, shortLabel: formattedYearLabel, longLabel: formattedYearLabel }];

      const cells: DonorPortalMatrixCellDto[] = targetPeriods.map((tp) => {
        const existing = byPeriodStr.get(tp.period);
        if (tp.period < pl.startPeriod || (pl.endPeriod && tp.period > pl.endPeriod)) {
          return {
            period: tp.period,
            shortLabel: tp.shortLabel,
            longLabel: tp.longLabel,
            dueAmount: 0,
            paidAmount: 0,
            status: 'not_yet',
          };
        }
        if (existing) {
          return {
            period: tp.period,
            shortLabel: tp.shortLabel,
            longLabel: tp.longLabel,
            dueAmount: existing.dueAmount,
            paidAmount: existing.paidAmount,
            status: existing.status,
          };
        }
        if (pl.status === 'paused' || pl.status === 'cancelled') {
          return {
            period: tp.period,
            shortLabel: tp.shortLabel,
            longLabel: tp.longLabel,
            dueAmount: 0,
            paidAmount: 0,
            status: 'waived',
          };
        }
        if (tp.period <= curPeriod) {
          return {
            period: tp.period,
            shortLabel: tp.shortLabel,
            longLabel: tp.longLabel,
            dueAmount: pl.amount,
            paidAmount: 0,
            status: 'unpaid',
          };
        }
        return {
          period: tp.period,
          shortLabel: tp.shortLabel,
          longLabel: tp.longLabel,
          dueAmount: pl.amount,
          paidAmount: 0,
          status: 'not_yet',
        };
      });

      let arrearsCount = 0;
      let arrearsAmount = 0;
      let totalPaid = 0;
      for (const p of plPeriods) {
        totalPaid += p.paidAmount;
        if ((p.status === 'unpaid' || p.status === 'partial') && p.period <= curPeriod) {
          arrearsCount++;
          arrearsAmount += Math.max(0, p.dueAmount - p.paidAmount);
        }
      }
      // If an active pledge has periods up to curPeriod not yet materialized in pledge_periods, count them as unpaid.
      if (pl.status === 'active') {
        const cap = pl.endPeriod && pl.endPeriod < curPeriod ? pl.endPeriod : curPeriod;
        let cursor = pl.startPeriod;
        let guard = 0;
        while (cursor <= cap && guard < 1200) {
          if (!byPeriodStr.has(cursor)) {
            arrearsCount++;
            arrearsAmount += pl.amount;
          }
          cursor = nextPeriod(cursor, pl.frequency);
          guard++;
        }
      }
      totalArrearsCount += arrearsCount;
      totalArrearsAmount += arrearsAmount;

      return {
        id: pl.id,
        fundName: fund?.name ?? '',
        fundNameBn: fund?.nameBn ?? null,
        headName: head?.name ?? '',
        headNameBn: head?.nameBn ?? null,
        subtypeName: subtype?.name ?? null,
        subtypeNameBn: subtype?.nameBn ?? null,
        frequency: pl.frequency,
        amount: pl.amount,
        startPeriod: pl.startPeriod,
        endPeriod: pl.endPeriod,
        status: pl.status,
        arrearsCount,
        arrearsAmount,
        totalPaid,
        cells,
      };
    });

  let totalDonatedPoisha = 0;
  let donationCount = 0;

  const donations: DonorPortalDonationDto[] = [...records.entries]
    .sort((a, b) => {
      const dateCmp = b.entryDate.localeCompare(a.entryDate);
      if (dateCmp !== 0) return dateCmp;
      const ta = a.postedAt?.getTime() ?? a.createdAt.getTime();
      const tb = b.postedAt?.getTime() ?? b.createdAt.getTime();
      return tb - ta || b.id.localeCompare(a.id);
    })
    .map((e) => {
      const receipt = receiptByEntryId.get(e.id);
      const isVoided =
        reversedEntryIds.has(e.id) || (receipt ? receipt.voidedByEntryId !== null : false);
      if (!isVoided) {
        donationCount++;
        totalDonatedPoisha += e.amount;
      }
      const fund = e.fundId ? fundMap.get(e.fundId) : undefined;
      const head = e.headId ? headMap.get(e.headId) : undefined;
      const subtype = e.subtypeId ? subtypeMap.get(e.subtypeId) : undefined;
      const pm = e.paymentMethodId ? pmMap.get(e.paymentMethodId) : undefined;
      const g = e.type === 'goods_receipt' ? goodsByEntryId.get(e.id) : undefined;

      return {
        entryId: e.id,
        type: e.type === 'goods_receipt' ? 'goods_receipt' : 'income',
        entryDate: e.entryDate,
        postedAtIso: (e.postedAt ?? e.createdAt).toISOString(),
        amount: e.amount,
        isInKind: e.isInKind,
        isVoided,
        fundName: fund?.name ?? '',
        fundNameBn: fund?.nameBn ?? null,
        headName: head?.name ?? '',
        headNameBn: head?.nameBn ?? null,
        subtypeName: subtype?.name ?? null,
        subtypeNameBn: subtype?.nameBn ?? null,
        paymentMethodLabel: pm?.label ?? null,
        receiptNo: receipt?.receiptNo ?? null,
        shareToken: receipt?.shareToken ?? null,
        goods: g
          ? {
              description: g.description,
              quantityMilli: g.quantityMilli,
              unitName: g.unitName,
              unitNameBn: g.unitNameBn,
              isValued: g.estimatedValue !== null && g.estimatedValue > 0,
            }
          : null,
      };
    });

  const merchantName = displayName(
    { name: session.tenant.name, nameBn: session.tenant.nameBn },
    locale,
  );
  const banglaQrMethods = buildBanglaQrDisplays(
    records.paymentMethods.filter((pm) => pm.type === 'bangla_qr' && pm.isActive),
    merchantName,
  );

  return {
    year,
    currentYear,
    institution: session.tenant,
    donor: {
      donorCode: session.donor.donorCode,
      name: session.donor.name,
      nameBn: session.donor.nameBn,
    },
    summary: {
      totalDonatedPoisha,
      donationCount,
      activePledgeCount,
      arrearsCount: totalArrearsCount,
      arrearsAmount: totalArrearsAmount,
    },
    monthLabels,
    pledges,
    donations,
    banglaQrMethods,
  };
}
