import { eq } from 'drizzle-orm';
import { z, type ZodError } from 'zod';
import {
  createTenantDb,
  readPlatformSettings,
  tables,
  type Ctx,
  type PlatformSettingsDto,
  type Role,
  type TenantDbDeps,
  type TenantMemberRow,
} from '@/db/repo';
import { normalizeBdMobile } from '@/lib/mobile';
import { trimText } from '@/lib/text';
import { audit } from '@/server/audit';
import type { Auth } from '@/server/auth/auth';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import {
  checkTenantInviteLimit,
  createStaffUserAndMembership,
  findUserByMobile,
  resetMemberTempPassword,
} from '@/server/auth/staff';
import { mapLedgerError, type ActionErr, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import type { AuditRequestMeta } from './service';

export const USER_SETTINGS_EXTRA_CODES = [
  'ALREADY_MEMBER',
  'ALREADY_INVITED',
  'LAST_ACTIVE_ADMIN',
  'INVITE_PENDING',
  'SELF_RESET_FORBIDDEN',
  'RATE_LIMITED',
  'NAME_REQUIRED',
] as const;

export type UserSettingsErrorCode = LedgerErrorCode | (typeof USER_SETTINGS_EXTRA_CODES)[number];

export class UserSettingsError extends Error {
  constructor(
    public readonly code: UserSettingsErrorCode,
    public readonly fieldErrors?: Record<string, string[]>,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'UserSettingsError';
  }
}

export interface UserSettingsDeps extends TenantDbDeps {
  auth: Auth;
  secret: string;
}

export interface MemberDto {
  membershipId: string;
  userId: string;
  name: string;
  mobile: string | null;
  email: string | null;
  role: Role;
  status: 'invited' | 'active' | 'disabled';
  headIds: string[];
  createdAt: string;
}

export interface IncomeHeadOptionDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isActive: boolean;
}

export interface PendingRestrictedTransferDto {
  id: string;
  fromFundCode: string;
  fromFundName: string;
  fromFundNameBn: string | null;
  amount: number;
  reason: string;
}

export interface UsersSettingsDataDto {
  writable: boolean;
  currentUserId: string;
  members: MemberDto[];
  incomeHeads: IncomeHeadOptionDto[];
  pendingRestrictedTransfers: PendingRestrictedTransferDto[];
  inviteSettings: PlatformSettingsDto;
}

export type AddMemberResultData =
  | { mode: 'invited'; member: MemberDto }
  | { mode: 'created'; member: MemberDto; tempPassword: string };

export interface ResetPasswordResultData {
  membershipId: string;
  tempPassword: string;
}

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1 && v.length <= 64, 'required');

const addMemberSchema = z.object({
  mobile: z
    .string()
    .transform((v) => trimText(v))
    .transform((v, ctx) => {
      const normalized = normalizeBdMobile(v);
      if (!normalized) {
        ctx.addIssue({ code: 'custom', message: 'invalidMobile' });
        return '';
      }
      return normalized;
    }),
  name: z
    .string()
    .transform(trimText)
    .refine((v) => v.length <= 100, 'tooLong')
    .optional(),
  role: z.enum(['inst_admin', 'cashier', 'collector']),
  headIds: z.array(requiredId).max(100).default([]),
});

const changeRoleSchema = z.object({
  membershipId: requiredId,
  role: z.enum(['inst_admin', 'cashier', 'collector']),
});

const toggleMemberSchema = z.object({
  membershipId: requiredId,
  active: z.boolean(),
});

const updateScopesSchema = z.object({
  membershipId: requiredId,
  headIds: z.array(requiredId).max(100),
});

const resetPasswordSchema = z.object({
  membershipId: requiredId,
});

function zodFieldErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    out[key] = out[key] ?? [];
    out[key]!.push(issue.message);
  }
  return out;
}

function parseOrThrow<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
  input: unknown,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new UserSettingsError('INVALID_INPUT', zodFieldErrors(parsed.error));
  return parsed.data;
}

export function mapUserSettingsError(err: unknown): ActionErr<UserSettingsErrorCode> {
  if (err instanceof UserSettingsError) {
    return err.fieldErrors ? { ok: false, code: err.code, fieldErrors: err.fieldErrors } : { ok: false, code: err.code };
  }
  return mapLedgerError(err);
}

const ROLE_ORDER: Record<Role, number> = { inst_admin: 0, cashier: 1, collector: 2 };
const STATUS_ORDER: Record<MemberDto['status'], number> = { active: 0, invited: 1, disabled: 2 };

function toMemberDto(row: TenantMemberRow, headIds: string[]): MemberDto {
  return {
    membershipId: row.membershipId,
    userId: row.userId,
    name: row.name,
    mobile: row.mobile,
    email: row.email,
    role: row.role,
    status: row.status,
    headIds,
    createdAt: row.createdAt.toISOString(),
  };
}

function sortMembers(list: MemberDto[]): MemberDto[] {
  return [...list].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
      a.name.localeCompare(b.name),
  );
}

export async function getUsersSettingsData(ctx: Ctx, deps: TenantDbDeps): Promise<UsersSettingsDataDto> {
  requireCan(ctx, 'user.manage');
  const tdb = createTenantDb(ctx, deps);

  const [rawMembers, rawScopes, rawHeads, rawFunds, rawTransfers, inviteSettings] = await Promise.all([
    tdb.listTenantMembers(),
    tdb.select(tables.memberHeadScopes),
    tdb.select(tables.heads),
    tdb.select(tables.funds),
    tdb.select(tables.interfundTransfers, eq(tables.interfundTransfers.status, 'pending_approval')),
    readPlatformSettings(deps.db),
  ]);

  const scopeMap = new Map<string, string[]>();
  for (const sc of rawScopes) {
    const arr = scopeMap.get(sc.membershipId) ?? [];
    arr.push(sc.headId);
    scopeMap.set(sc.membershipId, arr);
  }

  const members = sortMembers(rawMembers.map((m) => toMemberDto(m, scopeMap.get(m.membershipId) ?? [])));

  const incomeHeads: IncomeHeadOptionDto[] = rawHeads
    .filter((h) => !h.isSystem && h.kind === 'income')
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((h) => ({ id: h.id, code: h.code, name: h.name, nameBn: h.nameBn, isActive: h.isActive }));

  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));
  const pendingRestrictedTransfers: PendingRestrictedTransferDto[] = rawTransfers
    .filter((t) => fundMap.get(t.fromFundId)?.isRestricted)
    .map((t) => {
      const f = fundMap.get(t.fromFundId)!;
      return {
        id: t.id,
        fromFundCode: f.code,
        fromFundName: f.name,
        fromFundNameBn: f.nameBn,
        amount: t.amount,
        reason: t.reason,
      };
    });

  return {
    writable: ctx.writable,
    currentUserId: ctx.user.id,
    members,
    incomeHeads,
    pendingRestrictedTransfers,
    inviteSettings,
  };
}

export async function addOrInviteMember(
  ctx: Ctx,
  deps: UserSettingsDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<AddMemberResultData, UserSettingsErrorCode>> {
  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    const input = parseOrThrow(addMemberSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const limit = await checkTenantInviteLimit(deps.db, deps.secret, ctx.tenant.id);
    if (!limit.allowed) {
      return { ok: false, code: 'RATE_LIMITED' };
    }

    const uniqueHeads = input.role === 'collector' ? [...new Set(input.headIds)] : [];
    for (const hid of uniqueHeads) {
      const h = await tdb.require(tables.heads, hid);
      if (h.isSystem || h.kind !== 'income') {
        throw new UserSettingsError('INVALID_INPUT', { headIds: ['invalidHead'] });
      }
    }

    const existingUser = await findUserByMobile(deps.db, input.mobile);
    if (existingUser) {
      if (existingUser.isSuperAdmin || !existingUser.isActive) {
        throw new UserSettingsError('FORBIDDEN');
      }

      const membershipId = await tdb.write(async (w) => {
        const rows = await w.select(tables.memberships, eq(tables.memberships.userId, existingUser.id));
        const existing = rows[0];
        if (existing) {
          if (existing.status === 'active') throw new UserSettingsError('ALREADY_MEMBER');
          if (existing.status === 'invited') throw new UserSettingsError('ALREADY_INVITED');
          await w.update(tables.memberships, existing.id, {
            role: input.role,
            status: 'invited',
            invitedBy: ctx.user.id,
          });
          await w.syncMemberHeadScopes(existing.id, uniqueHeads);
          await audit(w, ctx, {
            action: 'member.invite',
            entityType: 'membership',
            entityId: existing.id,
            before: { status: existing.status, role: existing.role },
            after: { userId: existingUser.id, role: input.role, status: 'invited', headIds: uniqueHeads },
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
          });
          return existing.id;
        }

        const inserted = await w.insert(tables.memberships, {
          userId: existingUser.id,
          role: input.role,
          status: 'invited',
          invitedBy: ctx.user.id,
        });
        if (uniqueHeads.length > 0) {
          await w.syncMemberHeadScopes(inserted.id, uniqueHeads);
        }
        await audit(w, ctx, {
          action: 'member.invite',
          entityType: 'membership',
          entityId: inserted.id,
          after: { userId: existingUser.id, role: input.role, status: 'invited', headIds: uniqueHeads },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
        return inserted.id;
      });

      const allMembers = await tdb.listTenantMembers();
      const row = allMembers.find((m) => m.membershipId === membershipId);
      if (!row) throw new UserSettingsError('NOT_FOUND');

      return {
        ok: true,
        data: { mode: 'invited', member: toMemberDto(row, uniqueHeads) },
      };
    }

    if (ctx.impersonation) throw new UserSettingsError('FORBIDDEN');
    const name = trimText(input.name ?? '');
    if (name.length === 0) {
      throw new UserSettingsError('NAME_REQUIRED', { name: ['required'] });
    }

    const created = await createStaffUserAndMembership(
      { auth: deps.auth, db: deps.db, client: deps.client },
      ctx,
      { name, mobile: input.mobile, role: input.role, headIds: uniqueHeads, meta },
    );
    if (!created.ok) {
      return { ok: false, code: 'ALREADY_MEMBER' };
    }

    const allMembers = await tdb.listTenantMembers();
    const row = allMembers.find((m) => m.membershipId === created.membershipId);
    if (!row) throw new UserSettingsError('NOT_FOUND');

    return {
      ok: true,
      data: {
        mode: 'created',
        member: toMemberDto(row, uniqueHeads),
        tempPassword: created.tempPassword,
      },
    };
  } catch (err) {
    return mapUserSettingsError(err);
  }
}

export async function changeMemberRole(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<MemberDto, UserSettingsErrorCode>> {
  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    const input = parseOrThrow(changeRoleSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const headIds = await tdb.write(async (w) => {
      const before = await w.require(tables.memberships, input.membershipId);
      if (before.role === 'inst_admin' && before.status === 'active' && input.role !== 'inst_admin') {
        const all = await w.select(tables.memberships);
        const otherAdmins = all.filter((m) => m.id !== before.id && m.role === 'inst_admin' && m.status === 'active');
        if (otherAdmins.length === 0) throw new UserSettingsError('LAST_ACTIVE_ADMIN');
      }

      if (before.role !== input.role) {
        const updated = await w.update(tables.memberships, before.id, { role: input.role });
        if (!updated) throw new UserSettingsError('NOT_FOUND');
        if (before.role === 'collector' && input.role !== 'collector') {
          await w.syncMemberHeadScopes(before.id, []);
        }
        await audit(w, ctx, {
          action: 'member.role.update',
          entityType: 'membership',
          entityId: before.id,
          before: { role: before.role, status: before.status },
          after: { role: updated.role, status: updated.status },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
      }

      const scopes = await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, before.id));
      return scopes.map((s) => s.headId);
    });

    const row = (await tdb.listTenantMembers()).find((m) => m.membershipId === input.membershipId);
    if (!row) throw new UserSettingsError('NOT_FOUND');
    return { ok: true, data: toMemberDto(row, headIds) };
  } catch (err) {
    return mapUserSettingsError(err);
  }
}

export async function setMemberActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<MemberDto, UserSettingsErrorCode>> {
  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    const input = parseOrThrow(toggleMemberSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const headIds = await tdb.write(async (w) => {
      const before = await w.require(tables.memberships, input.membershipId);
      if (before.status === 'invited' && input.active) {
        throw new UserSettingsError('INVITE_PENDING');
      }
      if (!input.active && before.role === 'inst_admin' && before.status === 'active') {
        const all = await w.select(tables.memberships);
        const otherAdmins = all.filter((m) => m.id !== before.id && m.role === 'inst_admin' && m.status === 'active');
        if (otherAdmins.length === 0) throw new UserSettingsError('LAST_ACTIVE_ADMIN');
      }

      const nextStatus = input.active ? 'active' : 'disabled';
      if (before.status !== nextStatus) {
        const updated = await w.update(tables.memberships, before.id, { status: nextStatus });
        if (!updated) throw new UserSettingsError('NOT_FOUND');
        if (input.active) {
          await w.ensureMemberDonor(before.userId, meta);
        }
        await audit(w, ctx, {
          action: input.active ? 'member.enable' : 'member.disable',
          entityType: 'membership',
          entityId: before.id,
          before: { role: before.role, status: before.status },
          after: { role: updated.role, status: updated.status },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
      }

      const scopes = await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, before.id));
      return scopes.map((s) => s.headId);
    });

    const row = (await tdb.listTenantMembers()).find((m) => m.membershipId === input.membershipId);
    if (!row) throw new UserSettingsError('NOT_FOUND');
    return { ok: true, data: toMemberDto(row, headIds) };
  } catch (err) {
    return mapUserSettingsError(err);
  }
}

export async function updateMemberHeadScopes(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<MemberDto, UserSettingsErrorCode>> {
  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updateScopesSchema, rawInput);
    const uniqueHeads = [...new Set(input.headIds)];
    const tdb = createTenantDb(ctx, deps);

    await tdb.write(async (w) => {
      const target = await w.require(tables.memberships, input.membershipId);
      for (const hid of uniqueHeads) {
        const head = await w.require(tables.heads, hid);
        if (head.isSystem || head.kind !== 'income') {
          throw new UserSettingsError('INVALID_INPUT', { headIds: ['invalidHead'] });
        }
      }
      const beforeScopes = (
        await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, target.id))
      ).map((s) => s.headId);

      await w.syncMemberHeadScopes(target.id, uniqueHeads);

      await audit(w, ctx, {
        action: 'member.scopes.update',
        entityType: 'membership',
        entityId: target.id,
        before: { headIds: beforeScopes },
        after: { headIds: uniqueHeads },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    });

    const row = (await tdb.listTenantMembers()).find((m) => m.membershipId === input.membershipId);
    if (!row) throw new UserSettingsError('NOT_FOUND');
    return { ok: true, data: toMemberDto(row, uniqueHeads) };
  } catch (err) {
    return mapUserSettingsError(err);
  }
}

export async function resetMemberPassword(
  ctx: Ctx,
  deps: Omit<UserSettingsDeps, 'secret'>,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<ResetPasswordResultData, UserSettingsErrorCode>> {
  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    if (ctx.impersonation) return { ok: false, code: 'FORBIDDEN' };
    const input = parseOrThrow(resetPasswordSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const membership = await tdb.require(tables.memberships, input.membershipId);
    if (membership.userId === ctx.user.id) {
      throw new UserSettingsError('SELF_RESET_FORBIDDEN');
    }

    const res = await resetMemberTempPassword(
      { auth: deps.auth, db: deps.db, client: deps.client },
      ctx,
      { targetUserId: membership.userId, membershipId: membership.id, meta },
    );
    if (!res.ok) return { ok: false, code: res.code };

    return { ok: true, data: { membershipId: membership.id, tempPassword: res.tempPassword } };
  } catch (err) {
    return mapUserSettingsError(err);
  }
}
