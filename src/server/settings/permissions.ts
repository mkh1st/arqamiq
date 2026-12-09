import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import {
  EDITABLE_ROLES,
  MATRIX,
  NON_GRANTABLE_CAPABILITIES,
  assertWritable,
  defaultConditionFor,
  requireCan,
  type Capability,
  type ConditionName,
  type EditableRole,
} from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import type { AuditRequestMeta } from './service';

export const CAPABILITY_ORDER: readonly Capability[] = [
  'entry.income',
  'entry.expense',
  'entry.reverse',
  'goods.receive',
  'goods.dispose',
  'goods.writeoff',
  'donor.manage',
  'donor.quickadd',
  'donor.pin.reset',
  'receipt.share',
  'receipt.rotate_link',
  'receipt_book.manage',
  'receipt_book.view_all',
  'report.own',
  'report.all',
  'fund.manage',
  'user.manage',
  'transfer.manage',
  'period.manage',
  'feedback.submit',
] as const;

export interface RolePermissionCellDto {
  role: EditableRole;
  allowed: boolean;
  unconditional: boolean;
  defaultAllowed: boolean;
  defaultCondition: ConditionName | null;
  supportsUnconditional: boolean;
  overridden: boolean;
}

export interface PermissionRowDto {
  capability: Capability;
  locked: boolean;
  roles: Record<EditableRole, RolePermissionCellDto>;
}

export interface RolePermissionsPageDataDto {
  writable: boolean;
  hasOverrides: boolean;
  rows: PermissionRowDto[];
}

const updateSchema = z.object({
  role: z.enum(EDITABLE_ROLES),
  capability: z.string().min(1).max(64),
  allowed: z.boolean(),
  unconditional: z.boolean().optional(),
});

function matrixDefaultAllowed(cap: Capability, role: EditableRole): boolean {
  const row = MATRIX[cap] as Partial<Record<EditableRole, true | ConditionName>>;
  return Object.hasOwn(row, role);
}

function buildRows(
  storedRows: { role: EditableRole; capability: string; allowed: boolean; unconditional: boolean }[],
): { rows: PermissionRowDto[]; hasOverrides: boolean } {
  const byKey = new Map(storedRows.map((r) => [`${r.role}:${r.capability}`, r]));
  let hasOverrides = false;

  const rows: PermissionRowDto[] = CAPABILITY_ORDER.map((capability) => {
    const locked = NON_GRANTABLE_CAPABILITIES.has(capability);
    const cellFor = (role: EditableRole): RolePermissionCellDto => {
      const defaultAllowed = matrixDefaultAllowed(capability, role);
      const defaultCondition = defaultConditionFor(capability, role);
      const supportsUnconditional = !locked && defaultCondition !== null;
      const saved = locked ? undefined : byKey.get(`${role}:${capability}`);
      const allowed = saved ? saved.allowed : defaultAllowed;
      const unconditional = saved && supportsUnconditional && allowed ? saved.unconditional : false;
      const overridden = allowed !== defaultAllowed || unconditional;
      if (overridden) hasOverrides = true;
      return {
        role,
        allowed,
        unconditional,
        defaultAllowed,
        defaultCondition,
        supportsUnconditional,
        overridden,
      };
    };

    return {
      capability,
      locked,
      roles: {
        cashier: cellFor('cashier'),
        collector: cellFor('collector'),
      },
    };
  });

  return { rows, hasOverrides };
}

/** Loads all capabilities with their defaults, lock flags, and active per-tenant overrides (`user.manage` only). */
export async function getRolePermissionsData(
  ctx: Ctx,
  deps: TenantDbDeps,
): Promise<RolePermissionsPageDataDto> {
  requireCan(ctx, 'user.manage');
  const tdb = createTenantDb(ctx, deps);
  const stored = await tdb.select(tables.rolePermissions);
  const { rows, hasOverrides } = buildRows(stored);
  return {
    writable: ctx.writable,
    hasOverrides,
    rows,
  };
}

/** Upserts a single `(role, capability)` override in `role_permissions` and writes an audit row in the same tx. */
export async function updateRolePermission(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>> {
  const parsed = updateSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>,
    };
  }
  const input = parsed.data;
  if (!Object.hasOwn(MATRIX, input.capability)) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: { capability: ['unknown'] } };
  }
  const cap = input.capability as Capability;

  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    if (NON_GRANTABLE_CAPABILITIES.has(cap)) {
      return { ok: false, code: 'FORBIDDEN' };
    }

    const now = new Date();
    const defaultCond = defaultConditionFor(cap, input.role);
    const unconditional = input.allowed && defaultCond !== null ? Boolean(input.unconditional) : false;

    const data = await createTenantDb(ctx, deps).write(async (w) => {
      const [existing] = await w.select(
        tables.rolePermissions,
        and(eq(tables.rolePermissions.role, input.role), eq(tables.rolePermissions.capability, cap)),
      );
      const before = existing
        ? { role: existing.role, capability: existing.capability, allowed: existing.allowed, unconditional: existing.unconditional }
        : { role: input.role, capability: cap, allowed: matrixDefaultAllowed(cap, input.role), unconditional: false };

      let entityId: string;
      if (existing) {
        const updated = await w.update(tables.rolePermissions, existing.id, {
          allowed: input.allowed,
          unconditional,
          updatedBy: ctx.user.id,
          updatedAt: now,
        });
        entityId = updated?.id ?? existing.id;
      } else {
        const inserted = await w.insert(tables.rolePermissions, {
          id: ulid(),
          role: input.role,
          capability: cap,
          allowed: input.allowed,
          unconditional,
          updatedBy: ctx.user.id,
          updatedAt: now,
        });
        entityId = inserted.id;
      }

      await audit(w, ctx, {
        action: 'role_permission.update',
        entityType: 'role_permission',
        entityId,
        before,
        after: { role: input.role, capability: cap, allowed: input.allowed, unconditional },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      const stored = await w.select(tables.rolePermissions);
      const { rows, hasOverrides } = buildRows(stored);
      return { writable: ctx.writable, hasOverrides, rows };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/** Resets every overridden role permission back to the MATRIX default via updates (no hard deletes). */
export async function resetRolePermissions(
  ctx: Ctx,
  deps: TenantDbDeps,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>> {
  try {
    requireCan(ctx, 'user.manage');
    assertWritable(ctx);
    const now = new Date();

    const data = await createTenantDb(ctx, deps).write(async (w) => {
      const storedBefore = await w.select(tables.rolePermissions);
      const changed: { role: EditableRole; capability: string; allowed: boolean; unconditional: boolean }[] = [];

      for (const row of storedBefore) {
        if (!Object.hasOwn(MATRIX, row.capability)) continue;
        const cap = row.capability as Capability;
        if (NON_GRANTABLE_CAPABILITIES.has(cap)) continue;
        const defaultAllowed = matrixDefaultAllowed(cap, row.role);
        if (row.allowed === defaultAllowed && row.unconditional === false) continue;

        changed.push({
          role: row.role,
          capability: cap,
          allowed: row.allowed,
          unconditional: row.unconditional,
        });
        await w.update(tables.rolePermissions, row.id, {
          allowed: defaultAllowed,
          unconditional: false,
          updatedBy: ctx.user.id,
          updatedAt: now,
        });
      }

      if (changed.length > 0) {
        await audit(w, ctx, {
          action: 'role_permission.update',
          entityType: 'role_permission',
          entityId: ctx.tenant.id,
          before: { overrides: changed },
          after: { resetToDefault: true, updatedCount: changed.length },
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        });
      }

      const storedAfter = await w.select(tables.rolePermissions);
      const { rows, hasOverrides } = buildRows(storedAfter);
      return { writable: ctx.writable, hasOverrides, rows };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}
