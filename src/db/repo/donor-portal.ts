import type { Client } from '@libsql/client';
import { and, desc, eq, gt, inArray, isNotNull, or } from 'drizzle-orm';
import {
  donorSessions,
  donorPaymentReports,
  donors,
  funds,
  goodsUnits,
  headFunds,
  headSubtypes,
  heads,
  inventoryItems,
  journalEntries,
  paymentIntents,
  paymentMethods,
  pledgePeriods,
  pledges,
  receipts,
  tenantSlugAliases,
  tenants,
} from '../schema';
import { ulid } from '@/lib/ulid';
import { withWrite, type Db } from '../write';
import { insertAuditRow } from './audit';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const TRANSFER_TYPES = ['bank', 'bkash'] as const;

export async function loadDonorTransferData(db: Db, tenantId: string, donorId: string) {
  const [accounts, reports] = await Promise.all([
    db.select({
      id: paymentMethods.id, label: paymentMethods.label, accountNumber: paymentMethods.accountNumber,
    }).from(paymentMethods).where(and(
      eq(paymentMethods.tenantId, tenantId), eq(paymentMethods.isActive, true),
      eq(paymentMethods.donorTransferEnabled, true), isNotNull(paymentMethods.accountNumber),
      inArray(paymentMethods.type, [...TRANSFER_TYPES]),
    )),
    db.select({
      id: donorPaymentReports.id, reference: donorPaymentReports.reference,
      amount: donorPaymentReports.amount, status: donorPaymentReports.status,
    }).from(donorPaymentReports).where(and(
      eq(donorPaymentReports.tenantId, tenantId), eq(donorPaymentReports.donorId, donorId),
    )).orderBy(desc(donorPaymentReports.createdAt)).limit(20),
  ]);
  return { accounts, reports };
}

export async function submitDonorPaymentReport(client: Client, input: {
  sessionId: string; tenantId: string; donorId: string; paymentMethodId: string;
  reference: string; amount: number; note: string | null; now: Date;
}): Promise<string | null> {
  return withWrite(client, async (tx) => {
    const [session] = await tx.select({ id: donorSessions.id }).from(donorSessions)
      .innerJoin(donors, eq(donors.id, donorSessions.donorId))
      .innerJoin(tenants, eq(tenants.id, donors.tenantId)).where(and(
        eq(donorSessions.id, input.sessionId), gt(donorSessions.expiresAt, input.now),
        eq(donors.id, input.donorId), eq(donors.tenantId, input.tenantId),
        eq(donors.isActive, true), eq(tenants.status, 'active'),
      )).limit(1);
    if (!session) return null;
    const { accounts } = await loadDonorTransferData(tx, input.tenantId, input.donorId);
    if (!accounts.some((account) => account.id === input.paymentMethodId)) return null;
    const [existing] = await tx.select({
      id: donorPaymentReports.id, amount: donorPaymentReports.amount, note: donorPaymentReports.note,
    }).from(donorPaymentReports).where(and(
      eq(donorPaymentReports.tenantId, input.tenantId), eq(donorPaymentReports.donorId, input.donorId),
      eq(donorPaymentReports.paymentMethodId, input.paymentMethodId), eq(donorPaymentReports.reference, input.reference),
    )).limit(1);
    if (existing) return existing.amount === input.amount && existing.note === input.note ? existing.id : null;
    const id = ulid();
    await tx.insert(donorPaymentReports).values({
      id, tenantId: input.tenantId, donorId: input.donorId, paymentMethodId: input.paymentMethodId,
      reference: input.reference, amount: input.amount, note: input.note, createdAt: input.now,
    });
    await insertAuditRow(tx, {
      tenantId: input.tenantId, actorDonorId: input.donorId, action: 'donor_payment.report',
      actorUserId: null, effectiveUserId: null, impersonationSessionId: null,
      entityType: 'donor_payment_report', entityId: id, before: null, ipAddress: null, userAgent: null,
      after: { paymentMethodId: input.paymentMethodId, amount: input.amount, status: 'pending' },
    });
    return id;
  });
}

export async function isDonorSessionActive(
  db: Db,
  sessionId: string,
  tenantId: string,
  donorId: string,
  now: Date,
): Promise<{ active: boolean; donorMobile: string | null }> {
  const [row] = await db
    .select({ id: donorSessions.id, mobile: donors.mobile })
    .from(donorSessions)
    .innerJoin(donors, eq(donors.id, donorSessions.donorId))
    .innerJoin(tenants, eq(tenants.id, donors.tenantId))
    .where(
      and(
        eq(donorSessions.id, sessionId),
        gt(donorSessions.expiresAt, now),
        eq(donors.id, donorId),
        eq(donors.tenantId, tenantId),
        eq(donors.isActive, true),
        isNotNull(donors.pinHash),
        eq(tenants.status, 'active'),
      ),
    )
    .limit(1);
  return row ? { active: true, donorMobile: row.mobile } : { active: false, donorMobile: null };
}

export async function loadDonorBkashCheckoutRecords(db: Db, tenantId: string, donorId: string) {
  const [rawMethods, rawFunds, rawHeads, rawHeadFunds, rawSubtypes, rawIntents] = await Promise.all([
    db
      .select({
        id: paymentMethods.id,
        label: paymentMethods.label,
        accountNumber: paymentMethods.accountNumber,
        configEncrypted: paymentMethods.configEncrypted,
      })
      .from(paymentMethods)
      .where(
        and(
          eq(paymentMethods.tenantId, tenantId),
          eq(paymentMethods.type, 'bkash'),
          eq(paymentMethods.isActive, true),
          isNotNull(paymentMethods.configEncrypted),
        ),
      ),
    db
      .select({
        id: funds.id,
        code: funds.code,
        name: funds.name,
        nameBn: funds.nameBn,
        isDefault: funds.isDefault,
        sortOrder: funds.sortOrder,
      })
      .from(funds)
      .where(and(eq(funds.tenantId, tenantId), eq(funds.isActive, true))),
    db
      .select({
        id: heads.id,
        code: heads.code,
        name: heads.name,
        nameBn: heads.nameBn,
        scope: heads.scope,
        sortOrder: heads.sortOrder,
      })
      .from(heads)
      .where(
        and(
          eq(heads.tenantId, tenantId),
          eq(heads.kind, 'income'),
          eq(heads.isActive, true),
          eq(heads.isSystem, false),
        ),
      ),
    db
      .select({ headId: headFunds.headId, fundId: headFunds.fundId })
      .from(headFunds)
      .where(eq(headFunds.tenantId, tenantId)),
    db
      .select({
        id: headSubtypes.id,
        headId: headSubtypes.headId,
        code: headSubtypes.code,
        name: headSubtypes.name,
        nameBn: headSubtypes.nameBn,
        sortOrder: headSubtypes.sortOrder,
      })
      .from(headSubtypes)
      .where(and(eq(headSubtypes.tenantId, tenantId), eq(headSubtypes.isActive, true))),
    db
      .select({
        id: paymentIntents.id,
        amount: paymentIntents.amount,
        status: paymentIntents.status,
        providerRef: paymentIntents.providerRef,
        providerTxnId: paymentIntents.providerTxnId,
        rawPayload: paymentIntents.rawPayload,
        fundId: paymentIntents.fundId,
        headId: paymentIntents.headId,
        createdAt: paymentIntents.createdAt,
        receiptNo: receipts.receiptNo,
        shareToken: receipts.shareToken,
      })
      .from(paymentIntents)
      .leftJoin(
        receipts,
        and(eq(receipts.tenantId, paymentIntents.tenantId), eq(receipts.entryId, paymentIntents.entryId)),
      )
      .where(
        and(
          eq(paymentIntents.tenantId, tenantId),
          eq(paymentIntents.donorId, donorId),
          eq(paymentIntents.provider, 'bkash'),
        ),
      )
      .orderBy(desc(paymentIntents.createdAt))
      .limit(10),
  ]);

  return {
    methods: rawMethods,
    funds: rawFunds,
    heads: rawHeads,
    headFunds: rawHeadFunds,
    subtypes: rawSubtypes,
    intents: rawIntents,
  };
}

export interface DonorPortalTenantRow {
  id: string;
  slug: string;
  name: string;
  nameBn: string | null;
  address: string;
}

export interface DonorAuthRow {
  id: string;
  tenantId: string;
  donorCode: string;
  name: string;
  nameBn: string | null;
  pinHash: string | null;
  pinFailedAttempts: number;
  pinLockedUntil: Date | null;
}

export interface DonorSessionLookupRow {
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

export interface RecordDonorPinFailureParams {
  tenantId: string;
  donorId: string;
  now: Date;
  maxAttempts: number;
  lockDurationMs: number;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface RecordDonorPinFailureResult {
  locked: boolean;
  lockedUntil: Date | null;
  failedAttempts: number;
}

export interface CreateDonorSessionParams {
  sessionId: string;
  tenantId: string;
  donorId: string;
  donorCode: string;
  tokenHash: string;
  expiresAt: Date;
  now: Date;
  replaceTokenHash?: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

export async function findActiveTenantBySlugOrAlias(
  db: Db,
  slug: string,
): Promise<DonorPortalTenantRow | null> {
  if (!SLUG_RE.test(slug)) return null;
  const [row] = await db
    .select({
      id: tenants.id,
      slug: tenants.slug,
      name: tenants.name,
      nameBn: tenants.nameBn,
      address: tenants.address,
    })
    .from(tenants)
    .leftJoin(
      tenantSlugAliases,
      and(eq(tenantSlugAliases.tenantId, tenants.id), eq(tenantSlugAliases.slug, slug)),
    )
    .where(
      and(
        or(eq(tenants.slug, slug), eq(tenantSlugAliases.slug, slug)),
        eq(tenants.status, 'active'),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function findActiveDonorByCode(
  db: Db,
  tenantId: string,
  donorCode: string,
): Promise<DonorAuthRow | null> {
  const [row] = await db
    .select({
      id: donors.id,
      tenantId: donors.tenantId,
      donorCode: donors.donorCode,
      name: donors.name,
      nameBn: donors.nameBn,
      pinHash: donors.pinHash,
      pinFailedAttempts: donors.pinFailedAttempts,
      pinLockedUntil: donors.pinLockedUntil,
    })
    .from(donors)
    .where(
      and(
        eq(donors.tenantId, tenantId),
        eq(donors.donorCode, donorCode),
        eq(donors.isActive, true),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function recordDonorPinFailure(
  client: Client,
  params: RecordDonorPinFailureParams,
): Promise<RecordDonorPinFailureResult> {
  return withWrite(client, async (tx) => {
    const [donor] = await tx
      .select({
        id: donors.id,
        donorCode: donors.donorCode,
        pinFailedAttempts: donors.pinFailedAttempts,
        pinLockedUntil: donors.pinLockedUntil,
      })
      .from(donors)
      .where(
        and(
          eq(donors.id, params.donorId),
          eq(donors.tenantId, params.tenantId),
          eq(donors.isActive, true),
        ),
      )
      .limit(1);

    if (!donor) {
      return { locked: false, lockedUntil: null, failedAttempts: 0 };
    }

    // Already locked: do not increment or emit a duplicate lockout audit row.
    if (donor.pinLockedUntil && donor.pinLockedUntil.getTime() > params.now.getTime()) {
      return {
        locked: true,
        lockedUntil: donor.pinLockedUntil,
        failedAttempts: donor.pinFailedAttempts,
      };
    }

    // Expired lock resets the counter before counting this new failure.
    const prevAttempts =
      donor.pinLockedUntil && donor.pinLockedUntil.getTime() <= params.now.getTime()
        ? 0
        : donor.pinFailedAttempts;
    const nextAttempts = prevAttempts + 1;
    const tripped = nextAttempts >= params.maxAttempts;
    const lockedUntil = tripped ? new Date(params.now.getTime() + params.lockDurationMs) : null;

    await tx
      .update(donors)
      .set({
        pinFailedAttempts: nextAttempts,
        pinLockedUntil: lockedUntil,
        updatedAt: params.now,
      })
      .where(and(eq(donors.id, donor.id), eq(donors.tenantId, params.tenantId)));

    await insertAuditRow(tx, {
      tenantId: params.tenantId,
      actorUserId: null,
      effectiveUserId: null,
      actorDonorId: donor.id,
      impersonationSessionId: null,
      action: tripped ? 'donor.login.locked' : 'donor.login.failure',
      entityType: 'donor',
      entityId: donor.id,
      before: null,
      after: tripped
        ? {
            donorCode: donor.donorCode,
            failedAttempts: nextAttempts,
            lockedUntil: lockedUntil!.toISOString(),
          }
        : {
            donorCode: donor.donorCode,
            failedAttempts: nextAttempts,
          },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return { locked: tripped, lockedUntil, failedAttempts: nextAttempts };
  });
}

export async function createDonorSessionTx(
  client: Client,
  params: CreateDonorSessionParams,
): Promise<void> {
  await withWrite(client, async (tx) => {
    if (params.replaceTokenHash) {
      await tx.delete(donorSessions).where(eq(donorSessions.tokenHash, params.replaceTokenHash));
    }

    await tx
      .update(donors)
      .set({
        pinFailedAttempts: 0,
        pinLockedUntil: null,
        updatedAt: params.now,
      })
      .where(and(eq(donors.id, params.donorId), eq(donors.tenantId, params.tenantId)));

    await tx.insert(donorSessions).values({
      id: params.sessionId,
      donorId: params.donorId,
      tokenHash: params.tokenHash,
      expiresAt: params.expiresAt,
      ipAddress: params.ipAddress,
      createdAt: params.now,
    });

    await insertAuditRow(tx, {
      tenantId: params.tenantId,
      actorUserId: null,
      effectiveUserId: null,
      actorDonorId: params.donorId,
      impersonationSessionId: null,
      action: 'donor.login.success',
      entityType: 'donor',
      entityId: params.donorId,
      before: null,
      after: { donorCode: params.donorCode },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
  });
}

export async function findDonorSessionByTokenHash(
  db: Db,
  tokenHash: string,
  now: Date,
): Promise<DonorSessionLookupRow | null> {
  const [row] = await db
    .select({
      sessionId: donorSessions.id,
      expiresAt: donorSessions.expiresAt,
      donor: {
        id: donors.id,
        tenantId: donors.tenantId,
        donorCode: donors.donorCode,
        name: donors.name,
        nameBn: donors.nameBn,
      },
      tenant: {
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        nameBn: tenants.nameBn,
        address: tenants.address,
      },
    })
    .from(donorSessions)
    .innerJoin(donors, eq(donors.id, donorSessions.donorId))
    .innerJoin(tenants, eq(tenants.id, donors.tenantId))
    .where(
      and(
        eq(donorSessions.tokenHash, tokenHash),
        gt(donorSessions.expiresAt, now),
        eq(donors.isActive, true),
        isNotNull(donors.pinHash),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function deleteDonorSessionByTokenHash(
  client: Client,
  tokenHash: string,
): Promise<boolean> {
  return withWrite(client, async (tx) => {
    const deleted = await tx
      .delete(donorSessions)
      .where(eq(donorSessions.tokenHash, tokenHash))
      .returning({ id: donorSessions.id });
    return deleted.length > 0;
  });
}

export async function loadDonorPortalRecords(
  db: Db,
  params: { tenantId: string; donorId: string },
) {
  const { tenantId, donorId } = params;

  const [donorPledges, donorEntries, tenantFunds, tenantHeads, tenantSubtypes, tenantPms] =
    await Promise.all([
      db
        .select()
        .from(pledges)
        .where(and(eq(pledges.tenantId, tenantId), eq(pledges.donorId, donorId))),
      db
        .select({
          id: journalEntries.id,
          type: journalEntries.type,
          entryDate: journalEntries.entryDate,
          fundId: journalEntries.fundId,
          headId: journalEntries.headId,
          subtypeId: journalEntries.subtypeId,
          paymentMethodId: journalEntries.paymentMethodId,
          amount: journalEntries.amount,
          isInKind: journalEntries.isInKind,
          postedAt: journalEntries.postedAt,
          createdAt: journalEntries.createdAt,
        })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.tenantId, tenantId),
            eq(journalEntries.donorId, donorId),
            eq(journalEntries.status, 'posted'),
            inArray(journalEntries.type, ['income', 'goods_receipt']),
          ),
        ),
      db
        .select({ id: funds.id, code: funds.code, name: funds.name, nameBn: funds.nameBn })
        .from(funds)
        .where(eq(funds.tenantId, tenantId)),
      db
        .select({ id: heads.id, code: heads.code, name: heads.name, nameBn: heads.nameBn })
        .from(heads)
        .where(eq(heads.tenantId, tenantId)),
      db
        .select({
          id: headSubtypes.id,
          headId: headSubtypes.headId,
          name: headSubtypes.name,
          nameBn: headSubtypes.nameBn,
        })
        .from(headSubtypes)
        .where(eq(headSubtypes.tenantId, tenantId)),
      db
        .select({
          id: paymentMethods.id,
          type: paymentMethods.type,
          label: paymentMethods.label,
          accountNumber: paymentMethods.accountNumber,
          isActive: paymentMethods.isActive,
        })
        .from(paymentMethods)
        .where(eq(paymentMethods.tenantId, tenantId)),
    ]);

  const pledgeIds = donorPledges.map((p) => p.id);
  const entryIds = donorEntries.map((e) => e.id);
  const goodsEntryIds = donorEntries.filter((e) => e.type === 'goods_receipt').map((e) => e.id);

  const [periods, entryReceipts, reversals, goodsItems] = await Promise.all([
    pledgeIds.length > 0
      ? db
          .select()
          .from(pledgePeriods)
          .where(and(eq(pledgePeriods.tenantId, tenantId), inArray(pledgePeriods.pledgeId, pledgeIds)))
      : Promise.resolve([]),
    entryIds.length > 0
      ? db
          .select({
            entryId: receipts.entryId,
            receiptNo: receipts.receiptNo,
            shareToken: receipts.shareToken,
            voidedByEntryId: receipts.voidedByEntryId,
          })
          .from(receipts)
          .where(and(eq(receipts.tenantId, tenantId), inArray(receipts.entryId, entryIds)))
      : Promise.resolve([]),
    entryIds.length > 0
      ? db
          .select({ reversesEntryId: journalEntries.reversesEntryId })
          .from(journalEntries)
          .where(
            and(
              eq(journalEntries.tenantId, tenantId),
              eq(journalEntries.status, 'posted'),
              eq(journalEntries.type, 'reversal'),
              inArray(journalEntries.reversesEntryId, entryIds),
            ),
          )
      : Promise.resolve([]),
    goodsEntryIds.length > 0
      ? db
          .select({
            receiptEntryId: inventoryItems.receiptEntryId,
            description: inventoryItems.description,
            quantityMilli: inventoryItems.quantityMilli,
            estimatedValue: inventoryItems.estimatedValue,
            unitName: goodsUnits.name,
            unitNameBn: goodsUnits.nameBn,
          })
          .from(inventoryItems)
          .innerJoin(goodsUnits, eq(goodsUnits.id, inventoryItems.unitId))
          .where(
            and(
              eq(inventoryItems.tenantId, tenantId),
              inArray(inventoryItems.receiptEntryId, goodsEntryIds),
            ),
          )
      : Promise.resolve([]),
  ]);

  return {
    pledges: donorPledges,
    periods,
    entries: donorEntries,
    receipts: entryReceipts,
    reversals,
    goodsItems,
    funds: tenantFunds,
    heads: tenantHeads,
    subtypes: tenantSubtypes,
    paymentMethods: tenantPms,
  };
}
