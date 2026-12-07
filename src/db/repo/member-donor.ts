import { eq } from 'drizzle-orm';
import { isSyntheticEmail } from '@/lib/mobile';
import { ulid } from '@/lib/ulid';
import * as s from '../schema';
import type { Db } from '../write';
import { insertAuditRow } from './audit';

const AUTO_CODE_RE = /^D-(\d+)$/i;

export interface EnsureMemberDonorInput {
  tenantId: string;
  user: {
    id: string;
    name: string;
    mobile: string | null;
    email: string | null;
  };
  actorUserId: string;
  effectiveUserId: string;
  impersonationSessionId?: string | null;
  meta?: {
    ipAddress?: string | null;
    userAgent?: string | null;
  };
}

/**
 * Ensures an active staff/role-holder user also has a donor profile in the tenant so they can
 * donate or pledge without manual duplicate entry. Idempotent by mobile or real email.
 */
export async function ensureMemberDonorTx(
  tx: Db,
  input: EnsureMemberDonorInput,
): Promise<{ id: string; donorCode: string; created: boolean }> {
  const realEmail =
    input.user.email && !isSyntheticEmail(input.user.email) ? input.user.email.trim() : null;

  const existingAll = await tx
    .select({
      id: s.donors.id,
      donorCode: s.donors.donorCode,
      mobile: s.donors.mobile,
      email: s.donors.email,
    })
    .from(s.donors)
    .where(eq(s.donors.tenantId, input.tenantId));

  if (input.user.mobile) {
    const byMobile = existingAll.find((d) => d.mobile === input.user.mobile);
    if (byMobile) {
      return { id: byMobile.id, donorCode: byMobile.donorCode, created: false };
    }
  }

  if (realEmail) {
    const emailLower = realEmail.toLowerCase();
    const byEmail = existingAll.find((d) => d.email?.toLowerCase() === emailLower);
    if (byEmail) {
      return { id: byEmail.id, donorCode: byEmail.donorCode, created: false };
    }
  }

  let maxSeq = 0;
  for (const row of existingAll) {
    const m = AUTO_CODE_RE.exec(row.donorCode);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isSafeInteger(n) && n > maxSeq) maxSeq = n;
    }
  }
  const donorCode = `D-${String(maxSeq + 1).padStart(4, '0')}`;
  const now = new Date();
  const id = ulid();

  await tx.insert(s.donors).values({
    id,
    tenantId: input.tenantId,
    donorCode,
    name: input.user.name,
    nameBn: null,
    mobile: input.user.mobile ?? null,
    email: realEmail,
    address: null,
    notes: null,
    pinHash: null,
    pinFailedAttempts: 0,
    pinLockedUntil: null,
    isActive: true,
    createdBy: input.effectiveUserId,
    createdAt: now,
    updatedAt: now,
  });

  await insertAuditRow(tx, {
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    effectiveUserId: input.effectiveUserId,
    impersonationSessionId: input.impersonationSessionId ?? null,
    action: 'donor.create',
    entityType: 'donor',
    entityId: id,
    before: null,
    after: {
      id,
      donorCode,
      name: input.user.name,
      nameBn: null,
      mobile: input.user.mobile ?? null,
      email: realEmail,
      address: null,
      notes: null,
      isActive: true,
      hasPin: false,
      autoFromMember: true,
    },
    ipAddress: input.meta?.ipAddress ?? null,
    userAgent: input.meta?.userAgent ?? null,
  });

  return { id, donorCode, created: true };
}
