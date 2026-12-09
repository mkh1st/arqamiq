import type { InstitutionType, TenantModules } from '@/server/tenants/presets';
import type { EDITABLE_ROLES, MEMBER_ROLES } from '../schema';

export type Role = (typeof MEMBER_ROLES)[number];
export type EditableRole = (typeof EDITABLE_ROLES)[number];

export interface RolePermissionOverride {
  readonly allowed: boolean;
  readonly unconditional: boolean;
}

export type RolePermissionOverrides = Readonly<Record<string, RolePermissionOverride>>;

/** The authenticated person, as the repo needs to know them (structurally the same as auth's PublicUser). */
export interface CtxUser {
  id: string;
  name: string;
  mobile: string | null;
  email: string | null;
  locale: 'bn' | 'en';
}

/**
 * Everything a request may rely on. Built once per request by getCtx(slug), then FROZEN: a handler
 * cannot swap its tenant, role or writability halfway through.
 */
export interface Ctx {
  /** The effective user (the one whose permissions apply). */
  readonly user: CtxUser;
  /** The real human. Differs from `user` only while a Super Admin impersonates (P11). */
  readonly actor: CtxUser;
  readonly tenant: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly nameBn: string | null;
    readonly type: InstitutionType;
    readonly status: 'active' | 'suspended';
    readonly receiptPrefix: string;
    readonly defaultLocale: 'bn' | 'en';
    readonly modules: TenantModules;
  };
  readonly membership: { readonly id: string; readonly role: Role; readonly status: 'active' };
  readonly role: Role;
  /** Per-tenant role permission overrides loaded from `role_permissions` for cashier/collector. */
  readonly rolePermissions?: RolePermissionOverrides;
  /** The audited session authorizing the effective identity. */
  readonly impersonation: { readonly id: string; readonly mode: 'read' | 'write'; readonly originalSessionId: string } | null;
  /** false for a suspended tenant (reads allowed, every write refused) and read-only impersonation. */
  readonly writable: boolean;
}

export interface TenantMeta {
  readonly status: 'active' | 'suspended';
  readonly receiptPrefix: string;
  readonly settings: Readonly<Record<string, unknown>>;
}

export type TenantErrorCode = 'NOT_FOUND' | 'FORBIDDEN_FIELD' | 'TENANT_SUSPENDED' | 'LEDGER_ONLY' | 'NO_ID_COLUMN';

export class TenantError extends Error {
  constructor(
    public readonly code: TenantErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'TenantError';
  }
}
