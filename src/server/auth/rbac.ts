import type { Ctx, EditableRole, Role } from '@/db/repo';
import { toEntryDate, todayDhaka } from '@/lib/date';

/**
 * Server-side authorisation (CONTEXT §5). The UI hides buttons; this decides. Every Server Action runs
 *   const ctx = await getCtx(slug); requireRole(ctx, ...) / requireCan(ctx, ...); assertWritable(ctx);
 *
 * Super Admin (platform) and donor capabilities are not tenant roles and live with their own code
 * (src/server/admin, donor portal): a tenant Ctx only ever carries inst_admin, cashier or collector.
 */
export type AuthzCode = 'FORBIDDEN' | 'READ_ONLY' | 'TENANT_SUSPENDED';

export const EDITABLE_ROLES = ['cashier', 'collector'] as const;
export type { EditableRole };

export class AuthzError extends Error {
  constructor(public readonly code: AuthzCode) {
    super(code);
    this.name = 'AuthzError';
  }
}

/** inst_admin > cashier > collector. Unknown roles rank 0 and pass nothing. */
const RANK: Readonly<Record<Role, number>> = { inst_admin: 3, cashier: 2, collector: 1 };

export function requireRole(ctx: Ctx, minimum: Role): void {
  const have = Object.hasOwn(RANK, ctx.role) ? RANK[ctx.role] : 0;
  // a mistyped `minimum` (JS callers, casts) must deny: `have < undefined` is false, which would let everybody in
  if (have === 0 || !Object.hasOwn(RANK, minimum) || have < RANK[minimum]) throw new AuthzError('FORBIDDEN');
}

/** What a rule may look at. A missing field makes a conditional rule deny (fail closed). */
export interface Entity {
  headId?: string;
  /** The collector's assigned heads (member_head_scopes), loaded by the caller through tenantDb. */
  assignedHeadIds?: readonly string[];
  /** Business date 'YYYY-MM-DD' (Asia/Dhaka). */
  entryDate?: string;
  /** When the entry was posted. */
  postedAt?: Date;
  /** The user who created the entry/receipt. */
  createdBy?: string;
}

type Condition = (ctx: Ctx, e: Entity, now: Date) => boolean;

const assignedHead: Condition = (_c, e) => !!e.headId && !!e.assignedHeadIds?.includes(e.headId);
const own: Condition = (c, e) => !!e.createdBy && e.createdBy === c.user.id;

const CONDITIONS = {
  assignedHead,
  assignedHeadToday: (c, e, now) => assignedHead(c, e, now) && e.entryDate === todayDhaka(now),
  own,
  ownSameDay: (c, e, now) => own(c, e, now) && !!e.postedAt && toEntryDate(e.postedAt) === todayDhaka(now),
} as const satisfies Record<string, Condition>;

type Rule = true | keyof typeof CONDITIONS;
type Matrix = Readonly<Record<string, Readonly<Partial<Record<Role, Rule>>>>>;

/**
 * The CONTEXT §5 matrix as data. A role that is absent from a row has NO access; a capability that is not
 * a key here is denied for everybody. `true` = unconditional, a string names the condition above.
 */
export const MATRIX = {
  'fund.manage': { inst_admin: true }, // funds, heads, sub-types, payment methods CRUD
  'user.manage': { inst_admin: true }, // users, roles, collector head scopes
  'transfer.manage': { inst_admin: true },
  'period.manage': { inst_admin: true }, // lock/unlock, overdraft toggle, opening balance
  'entry.income': { inst_admin: true, cashier: true, collector: 'assignedHeadToday' },
  'entry.expense': { inst_admin: true, cashier: true },
  'goods.receive': { inst_admin: true, cashier: true, collector: 'assignedHead' },
  'goods.dispose': { inst_admin: true, cashier: true }, // sell / distribute
  'goods.writeoff': { inst_admin: true },
  'donor.manage': { inst_admin: true, cashier: true }, // donors and pledges
  'donor.quickadd': { inst_admin: true, cashier: true, collector: true },
  'donor.pin.reset': { inst_admin: true, cashier: true },
  'entry.reverse': { inst_admin: true, cashier: 'ownSameDay' },
  'report.all': { inst_admin: true, cashier: true },
  'report.own': { inst_admin: true, cashier: true, collector: true },
  'receipt.share': { inst_admin: true, cashier: true, collector: 'own' },
  'receipt_book.manage': { inst_admin: true },
  'receipt_book.view_all': { inst_admin: true },
  'receipt.rotate_link': { inst_admin: true },
  'feedback.submit': { inst_admin: true, cashier: true },
} as const satisfies Matrix;

export type Capability = keyof typeof MATRIX;

export type ConditionName = keyof typeof CONDITIONS;

/**
 * Critical security/governance capabilities that can NEVER be delegated away from `inst_admin`.
 */
export const NON_GRANTABLE_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>([
  'user.manage',
  'transfer.manage',
  'period.manage',
  'goods.writeoff',
  'receipt.rotate_link',
]);

/**
 * Default safeguard condition applied when an editable role holds a conditional capability
 * (unless the admin explicitly sets `unconditional = true`).
 */
export function defaultConditionFor(capability: Capability, role: EditableRole): ConditionName | null {
  if (capability === 'entry.income' && role === 'collector') return 'assignedHeadToday';
  if (capability === 'goods.receive' && role === 'collector') return 'assignedHead';
  if (capability === 'entry.reverse') return 'ownSameDay';
  if (capability === 'receipt.share' && role === 'collector') return 'own';
  return null;
}

/**
 * Resolves the effective rule (`true`, condition name, or `false`) for `(ctx, capability)`,
 * combining per-tenant overrides from `ctx.rolePermissions` with the `MATRIX` defaults.
 * Fail-closed on unknown capability, unknown role, or malformed override structure.
 */
export function effectiveRule(ctx: Ctx, capability: string): Rule | false {
  if (!Object.hasOwn(MATRIX, capability)) return false;
  if (!Object.hasOwn(RANK, ctx.role)) return false;

  const cap = capability as Capability;
  const row = MATRIX[cap] as Partial<Record<Role, Rule>>;
  const matrixDefault: Rule | false = Object.hasOwn(row, ctx.role) ? (row[ctx.role] ?? false) : false;

  // inst_admin keeps all capabilities permanently so an institution cannot lock itself out.
  if (ctx.role === 'inst_admin') return matrixDefault;

  let direct: Rule | false = matrixDefault;
  if (!NON_GRANTABLE_CAPABILITIES.has(cap) && ctx.rolePermissions !== undefined) {
    if (typeof ctx.rolePermissions !== 'object' || ctx.rolePermissions === null) {
      return false;
    }
    if (Object.hasOwn(ctx.rolePermissions, cap)) {
      const ov = ctx.rolePermissions[cap];
      if (!ov || typeof ov.allowed !== 'boolean' || typeof ov.unconditional !== 'boolean') {
        return false;
      }
      if (!ov.allowed) {
        direct = false;
      } else {
        const cond = ov.unconditional ? null : defaultConditionFor(cap, ctx.role);
        direct = cond ?? true;
      }
    }
  }

  // Receipt-book management requires seeing books/members in the register.
  if (cap === 'receipt_book.view_all' && direct === false) {
    if (effectiveRule(ctx, 'receipt_book.manage') !== false) return true;
  }
  // Viewing all reports implies seeing own reports.
  if (cap === 'report.own' && direct === false) {
    if (effectiveRule(ctx, 'report.all') !== false) return true;
  }

  return direct;
}

/** Whether the role has `capability` enabled (ignoring entity-level conditions). */
export function hasCapability(ctx: Ctx, capability: string): boolean {
  if (ctx.impersonation && capability === 'donor.pin.reset') return false;
  return effectiveRule(ctx, capability) !== false;
}

/** Require having `capability` in general before evaluating an entity later in the transaction. */
export function requireHasCapability(ctx: Ctx, capability: string): void {
  if (!hasCapability(ctx, capability)) throw new AuthzError('FORBIDDEN');
}

/**
 * Can this context do `capability`, optionally on `entity`? Unknown capability, unknown role, missing
 * entity field: false. `now` is injectable for tests. Never throws.
 */
export function can(ctx: Ctx, capability: string, entity: Entity = {}, now: Date = new Date()): boolean {
  if (ctx.impersonation && capability === 'donor.pin.reset') return false;
  const rule = effectiveRule(ctx, capability);
  if (rule === false) return false;
  if (rule === true) return true;
  return CONDITIONS[rule](ctx, entity, now);
}

/** can(), as a guard. */
export function requireCan(ctx: Ctx, capability: string, entity: Entity = {}, now: Date = new Date()): void {
  if (!can(ctx, capability, entity, now)) throw new AuthzError('FORBIDDEN');
}

/**
 * Refuses writes in a context that is read-only: a suspended tenant, and (P11) a Super Admin impersonating
 * in read mode. resolveCtx sets `writable`; Ctx is frozen, so a handler cannot flip it.
 */
export function assertWritable(ctx: Ctx): void {
  if (ctx.writable) return;
  throw new AuthzError(ctx.tenant.status === 'suspended' ? 'TENANT_SUSPENDED' : 'READ_ONLY');
}
