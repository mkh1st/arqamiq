// The ONLY module application code may import from the database layer (lint enforces it).
// It exposes the scoped repository and the context resolver, never the raw database or client.
export { resolveCtx } from './context';
export { assertTenantWriteAccess, createTenantDb } from './tenant-db';
export type { TenantDb, TenantReader, TenantWriter, TenantDbDeps, LedgerAccountSpec, TenantMemberRow } from './tenant-db';
export { tables, EXEMPT_TABLES } from './tables';
export type { TenantTable } from './tables';
export { TenantError } from './types';
export type {
  Ctx,
  CtxUser,
  EditableRole,
  Role,
  RolePermissionOverride,
  RolePermissionOverrides,
  TenantMeta,
  TenantErrorCode,
} from './types';
export { insertAuditRow } from './audit';
export type { AuditRow } from './audit';
export { ensureMemberDonorTx } from './member-donor';
export type { EnsureMemberDonorInput } from './member-donor';
export type { Db } from '../write';
export { findSlugOwner, readPublishedLogo } from './institution';
export type { InstitutionProfile } from './institution';
export type { AuditFilters } from './audit';
export {
  changePlatformTenantStatus,
  isPlatformAdminSession,
  readPlatformHealth,
  readPlatformSettings,
  readPlatformTenantAdmins,
  readPlatformTenants,
  updatePlatformSettings,
} from './admin-console';
export type { PlatformSettingsDto, PlatformTenantAdminSummary } from './admin-console';
export { listPlatformFeedback, updatePlatformFeedback } from './feedback';
export { AUDIT_PAGE_SIZE } from './audit';
export {
  SYSTEM_GOODS_UNITS,
  ensureSystemGoodsUnits,
  listGoodsUnits,
  requireGoodsUnit,
  requireGoodsUnitInTx,
} from './goods-units';
export type { GoodsUnitRow } from './goods-units';
export {
  findActiveTenantBySlugOrAlias,
  findActiveDonorByCode,
  recordDonorPinFailure,
  createDonorSessionTx,
  findDonorSessionByTokenHash,
  deleteDonorSessionByTokenHash,
  loadDonorPortalRecords,
  loadDonorTransferData,
  loadDonorBkashCheckoutRecords,
  isDonorSessionActive,
  submitDonorPaymentReport,
} from './donor-portal';
export type {
  DonorPortalTenantRow,
  DonorAuthRow,
  DonorSessionLookupRow,
  RecordDonorPinFailureParams,
  RecordDonorPinFailureResult,
  CreateDonorSessionParams,
} from './donor-portal';
export {
  findBkashIntentForConfirm,
  resolveTenantSystemCtx,
  runSystemTenantLedgerWrite,
} from './payments';
export type {
  BkashIntentLookup,
  FoundBkashIntent,
  PaymentIntentRow,
  PaymentMethodRow,
} from './payments';
export {
  listTenantIdsBatch,
  findBalanceDriftForTenants,
  findTrialBalanceViolationsForTenants,
  findInterfundViolationsForTenants,
  listReceiptYearSnapshotsForTenants,
  findReceiptBookDriftForTenants,
  insertIntegrityAlerts,
  recordIntegrityRunStart,
  recordIntegrityRunFinish,
  readLatestIntegrityRuns,
} from './integrity';
export type {
  IntegrityCheckType,
  IntegrityRunStatus,
  IntegrityRunRow,
  BalanceDriftRow,
  TenantBalanceSumRow,
  ReceiptYearSnapshotRow,
  NewIntegrityAlert,
} from './integrity';
