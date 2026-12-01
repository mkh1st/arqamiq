# Progress Log — ArqamiQ — Intelligent Ledger for Modern Institutions

This file is an append-only history. The live state is in `ledger.json`.
Detail blocks are added when an AI agent runs:

```
node .ai/trigger-ledger-update.cjs --append-progress --notes="..."
```

---

## 2026-11-27 13:56 UTC — Phase P5: Period locks, overdraft toggle, opening balances, back-dating

**Status**: 🔄 in progress
**Next action**: Build inst_admin settings & ledger services for period locks/unlocks (with reason), fund overdraft toggle, opening balance entry, and settings.backdateDays

### Notes
Completed P5-S01 improvements (client validation, fund code badges) and P5-S02 (users/roles/collector scopes, must_change_password 0002 migration, CR06 temp password + invite consent, CR05 reset, ADMIN_CHANGE_BLOCKED + cancelPendingTransfer, 105 ledger smoke + 255 targeted vitest + 6/6 Chrome e2e)

### Files changed
- `src/db/schema.ts`
- `drizzle/0002_dashing_sleepwalker.sql`
- `src/db/repo/tenant-db.ts`
- `src/server/auth/staff.ts`
- `src/server/auth/service.ts`
- `src/server/ledger/transfers.ts`
- `src/server/settings/users.ts`
- `src/server/settings/user-actions.ts`
- `src/components/settings/users-view.tsx`
- `e2e/users.spec.ts`

---

## 2026-11-27 14:56 UTC — Phase P5: Institution profile, URL name choice and admin audit view

**Status**: 🔄 in progress
**Next action**: Ask user before changing institution create/slug flow, then build institution profile editor, slug update, and inst_admin audit log view (P5-S04)

### Notes
Completed P5-S02 improvement (proactive pending-transfer notice) and P5-S03 (period locks/unlocks with reason, overdraft toggle + red negative badge on dashboard & controls, one-time opening balance per fund, settings.backdateDays; 105 ledger smoke + 87 targeted vitest + 6/6 Chrome e2e)

### Files changed
- `src/db/repo/tenant-db.ts`
- `src/server/ledger/opening.ts`
- `src/server/ledger/periods.ts`
- `src/server/ledger/error-codes.ts`
- `src/server/settings/periods.ts`
- `src/server/settings/period-actions.ts`
- `src/components/settings/controls-view.tsx`
- `src/app/[locale]/(app)/t/[slug]/settings/controls/page.tsx`
- `src/app/[locale]/(app)/t/[slug]/page.tsx`
- `e2e/controls.spec.ts`

---

## 2026-11-27 19:58 UTC — Phase P5: Module toggles and parties management

**Status**: 🔄 in progress
**Next action**: Settings screen for modules (audited); Parties list/add/edit (no hard delete)

### Notes
Parallel steps P5-S04 polish, P6-S01 (Donors & PIN, 0004 migration), P8-S01 (Inter-fund transfers), and P9-S01 (Live dashboard) merged and verified. Fixed HTTP 404 streaming on /t/[slug] by removing route loading.tsx and fixed single-tenant redirect expectation in transfers E2E. Typecheck 0, lint 0, i18n ok, 105 ledger, 16 Vitest files/177 tests, 81 Playwright Chrome tests (360/375/1280px). Next: P5-S05.

### Files changed
- `src/server/donors/*`
- `src/components/donors/*`
- `src/components/entry/*`
- `src/server/ledger/transfers*`
- `src/app/[locale]/(app)/t/[slug]/transfers/*`
- `src/server/reports/dashboard*`
- `src/app/[locale]/(app)/t/[slug]/page.tsx`
- `e2e/*`

---

## 2026-11-28 00:57 UTC — Phase P5: Module toggles and parties management

**Status**: 🔄 in progress
**Next action**: Settings screen for modules (audited); Parties list/add/edit (no hard delete)

### Notes
Fixed P6-S01/P8-S01 review gaps (0005 migration) and merged/verified 4 parallel steps: P2-S05 (signup presets, 0006 migration, unblocking P5-S05), P6-S02 (pledges FIFO/advance/waive/reversal), P7-S01 (goods receive valued & unvalued memo + /goods), and P12-S01 (PWA manifest/icons/sw/offline/install prompt). Typecheck 0, lint 0, i18n ok, 105 ledger smoke, 208 Vitest across 12 files, 90 Playwright Chrome tests across 360/375/1280px. Next: P5-S05.

### Files changed
- `src/db/schema.ts`
- `drizzle/0005_spicy_wrecker.sql`
- `drizzle/0006_moaning_jigsaw.sql`
- `src/server/tenants/*`
- `src/server/ledger/*`
- `src/db/repo/goods-units.ts`
- `src/app/[locale]/*`
- `public/sw.js`
- `e2e/*`

---

## 2026-11-28 02:50 UTC — Phase P8: Loans: borrow, lend, part repayments, outstanding per party

**Status**: 🔄 in progress
**Next action**: Implement src/server/ledger/loan.ts (receive/repay/give/collect on postEntryTx), /t/[slug]/loans UI, dashboard due-date widget, and e2e/loans.spec.ts

### Notes
Merged & verified 4 parallel branches: P0-S06 (loan accounts/parties/loans + 0007 migration + triggers), P5-S05 (module toggles & parties CRUD, closing Phase P5), P6-S03 (donor portal + 12-cell matrix + receipts, closing P6), P7-S02 (goods sell/distribute/write-off with pro-rata BigInt math, closing P7), and P10-S01 (bKash AES-GCM crypto, execute+query checkout & verified webhook). Full Phase P5 verify green: typecheck 0, lint 0, 40 Vitest files/633 tests, i18n ok, 125 ledger smoke, 279 Chrome Playwright tests (360/375/1280px). Next: P8-S02.

### Files changed
- `src/db/schema.ts`
- `drizzle/0007_new_old_lace.sql`
- `src/db/triggers.sql`
- `.ai/LEDGER_RULES.md`
- `scripts/ledger-smoke.ts`
- `src/server/settings/modules-parties*`
- `src/server/donors/portal*`
- `src/app/[locale]/(donor)/d/*`
- `src/server/ledger/goods*`
- `src/server/payments/*`

---

## 2026-11-28 18:36 UTC — Phase P11: Super Admin console: tenants, suspend, health

**Status**: 🔄 in progress
**Next action**: Implement src/server/admin/* cross-tenant tenant list, suspend/unsuspend, and integrity_alerts health view with audited cross-tenant reads

### Notes
Completed Phases P8, P9, and P10 (45/51 done; 6 remaining, next P11-S01): P8-S02 loans (borrow/lend/repay/collect, loan_payments 0008 migration, reversals, receipts, dashboard due widget), P8-S03 intra-fund cash/bank moves (/bank + slip upload), P9-S02 all 7 reports + collector SQL isolation + hideReversed toggle, P9-S03 ExcelJS server export + lazy pdfmake Bangla PDF export (dashboard 40.3 KB / entry 58.6 KB gz), P9-S04 integrity_alerts (0009 migration) + batched 4-check nightly cron (/api/cron/integrity + vercel.json), P9-S05 P&L and Balance Position reports, and P10-S02 static Bangla QR (/payments, receipts, donor portal) + single-use cashier manual reconciliation with separate GATEWAY_FEE. Full gate green: typecheck 0, lint 0, 48 Vitest files/686 tests, i18n:check ok, 125 ledger smoke, 300 Chrome Playwright tests (360/375/1280px).

### Files changed
- `src/server/ledger/loan.ts`
- `src/server/ledger/cashMove.ts`
- `src/server/reports/reports.ts`
- `src/server/reports/pnl.ts`
- `src/lib/xlsx/report-xlsx.ts`
- `src/lib/pdf/report-pdf.ts`
- `src/server/admin/integrity.ts`
- `src/app/api/cron/integrity/route.ts`
- `src/server/payments/banglaqr.ts`
- `src/server/payments/reconcile.ts`
- `drizzle/0008_sharp_slayback.sql`
- `drizzle/0009_zippy_jackal.sql`
- `.ai/ledger.json`

---

## 2026-11-28 19:49 UTC — Phase P13: End-to-end journey and performance budget

**Status**: 🔄 in progress
**Next action**: Reduce full initial gzip payload on dashboard and entry below 150 KB, then rerun the strict 360px launch journey

### Notes
Phase P11 complete, commits 7faab58 (Super Admin console, suspension, audited health), 1da6568 (tenant-scoped impersonation, password elevation, audit attribution, expiry/exit), and 73ea2d4 (institution feedback, one vote per user, audited admin replies). Three subagents worked on the console, feedback, and launch journey. Full P11 npm run verify passed: typecheck, lint, 693 Vitest, i18n, 125 ledger smoke, and 309 production Chrome tests at 360/375/1280px. Ledger 48/51. P13-S01 stays open: the strict 360px launch case passed persisted signup-to-reversal/report and disposable SQLite cleanup, with throttled LCP 808/864 ms for dashboard/entry. Full initial JavaScript was 174653/193247 gzip bytes against a 150000-byte budget. The strict launch spec was run separately and remains local work in progress. No push or deployment.

### Files changed
- `.ai/ledger.json`
- `src/server/admin/tenants.ts`
- `src/server/admin/impersonation.ts`
- `src/server/auth/impersonation-store.ts`
- `src/server/feedback/service.ts`
- `e2e/admin-console.spec.ts`
- `e2e/admin-access.spec.ts`
- `e2e/feedback.spec.ts`
- `e2e/launch-journey.spec.ts`

---

## 2026-11-29 12:14 UTC — Phase P13: End-to-end journey and performance budget

**Status**: 🔄 in progress
**Next action**: Reduce remaining shared JavaScript on dashboard and entry by separating server-rendered navigation and localized UI from interactive client components; rerun strict 360px production Chrome budget

### Notes
P13-S01 in progress. Three subagents investigated entry, shell, and bundler in parallel. Commit 7cde9c3 defers optional entry controls, navigation drawer, impersonation banner, and install prompt while preserving offline registration. Typecheck, lint, i18n, 9 targeted Vitest, 125 ledger checks, and 57 affected production Chrome tests at 360/375/1280px passed. Strict 360px signup-to-report journey and LCP passed functionally, with disposable DB and sidecars removed. Dashboard cold gzip 163927 B and LCP 868 ms; entry 185399 B and 1464 ms. Both JavaScript payloads still exceed 150000 B. Isolated Webpack runtime was 2265 B larger than baseline Turbopack. P13-S02 and P13-S03 remain dependent. Strict spec remains local pending budget. No push or deployment.

### Files changed
- `.ai/ledger.json`
- `src/app/[locale]/(app)/layout.tsx`
- `src/components/entry/entry-form.tsx`
- `src/components/layout/app-shell.tsx`
- `src/components/layout/bottom-nav.tsx`
- `src/components/pwa/pwa-manager.tsx`
- `src/components/pwa/install-banner.tsx`
- `e2e/launch-journey.spec.ts`

---

## 2026-11-29 13:23 UTC — Phase P13: Production deploy on Vercel + Turso with release security review

**Status**: 🔄 in progress
**Next action**: Confirm the Vercel project and Turso production target, complete release security review and run the full pre-release verification gate

### Notes
P13-S01 completed in 1b6f9db. Three subagents worked on navigation, entry, and runtime analysis. Workspace navigation and initial labels now render on the server, and optional entry controls load on demand. Dedicated cold Chrome run at 360×740 passed persisted signup, posting, receipt, reversal and reporting. Dashboard 141462 B gzip / 744 ms LCP / 71.8 ms TTFB. Entry 149308 B gzip / 600 ms LCP / 71.6 ms TTFB. The LCP project runs after functional projects to avoid concurrent CPU contention observed in a four-worker profiling run. 126 targeted production Chrome regressions at 360/375/1280px, 113 Vitest, typecheck, lint, i18n and 125 ledger checks passed. Disposable SQLite database and sidecars removed and verified absent. Ledger 49/51. P13-S02 next; production deployment and Android still pending. No push.

### Files changed
- `.ai/ledger.json`
- `e2e/launch-journey.spec.ts`
- `playwright.config.ts`
- `src/components/layout/workspace-layout.tsx`
- `src/components/layout/workspace-nav.tsx`
- `src/components/entry/entry-form.tsx`
- `src/components/entry/entry-secondary-fields.tsx`

---

## 2026-11-30 00:30 UTC — Phase P13: Production deploy on Vercel + Turso with release security review

**Status**: 🔄 in progress
**Next action**: Restore Vercel authentication and confirm the production Vercel project and Turso database, then close release review findings and run the full serial gate on the release candidate

### Notes
P13-S02 release readiness. Three subagents reviewed auth/tenancy/impersonation, payments/integrity, and Android prerequisites. Local commit 0d49f4f closes three auth guard gaps. Typecheck, lint, 695 serial Vitest tests, i18n, 125 ledger checks and 51 targeted production Chrome tests at 360/375/1280px passed on disposable SQLite. Vercel sign-in and named production targets remain outstanding. Before release, close transaction-time revocation, consistent receipt snapshot and CSP reporting checks, verify cron on production and keep live bKash pending merchant sandbox proof. Full serial Chrome release gate remains due on the final candidate. Android depends on production HTTPS origin and signing certificate fingerprint. No push, deployment or production migration.

### Files changed
- `.ai/ledger.json`
- `src/server/auth/auth.ts`
- `src/server/settings/users.ts`
- `src/app/api/upload/presign/route.ts`

---

## 2026-11-30 00:59 UTC — Phase P13: Production deploy on Vercel + Turso with release security review

**Status**: 🔄 in progress
**Next action**: Restore Vercel sign-in and confirm the production Vercel project and Turso database, run the full serial browser release gate and verify the production rollout

### Notes
P13-S02: three subagents completed authorization, receipt integrity and CSP reporting in parallel. Commit c2dbd6c rechecks tenant/role and impersonation at write time, applies the guard to credential transactions, rechecks platform sessions for tenant suspension, reads receipt counters and aggregates in one snapshot, and adds a bounded CSP collector that logs only directive and mode. Typecheck, lint, 703 serial Vitest tests, i18n, 125 ledger checks and 48 targeted production Chrome tests at 360/375/1280px passed on disposable SQLite. Vercel sign-in and verified production Vercel/Turso targets are outstanding. Full serial browser gate, production database/backup checks, live CSP/cron and bKash merchant sandbox proof remain due. No push, deploy or migration. Android depends on production.

### Files changed
- `.ai/ledger.json`
- `src/db/repo/tenant-db.ts`
- `src/server/auth/staff.ts`
- `src/db/repo/admin-console.ts`
- `src/db/repo/integrity.ts`
- `src/server/admin/integrity.ts`
- `src/app/api/csp-report/route.ts`
- `e2e/csp.spec.ts`

---

## 2026-11-30 01:39 UTC — Phase P13: Production deploy on Vercel + Turso with release security review

**Status**: 🔄 in progress
**Next action**: Restore Vercel sign-in, identify the production Vercel project and Turso database, and complete production backup, migration and live rollout verification

### Notes
P13-S02 local serial pre-release gate passed. c92a439 fixes a Chrome pagination test race where auto-load removed the fallback button before the test queried it. Final evidence: 703 serial Vitest tests, 125 ledger checks, 313 one-worker production Chrome tests at 360/375/1280px, typecheck, lint and i18n. Isolated launch dashboard 141462 B gzip and 900 ms LCP; entry 149308 B and 804 ms. Verified disposable SQLite cleanup. Three subagents checked hosting access, release evidence and Android readiness in parallel. No Vercel authentication or named Vercel/Turso production targets. Production backup, migration, live auth/CSP/cron and merchant sandbox evidence remain open. Android depends on the production origin. No push or deployment.

### Files changed
- `.ai/ledger.json`
- `e2e/transactions.spec.ts`

---

## 2026-11-30 09:50 UTC — Phase P13: Production deploy on Vercel + Turso with release security review

**Status**: 🔄 in progress
**Next action**: Restore Vercel sign-in, identify the production Vercel project and Turso database, and complete production backup, migration and live rollout verification

### Notes
P13 release prep. Three subagents checked Vercel, Turso, and Android in parallel. a720f86 fixed Better Auth error recognition across bundles. Typecheck, lint, 186 targeted Vitest tests, 125 isolated ledger checks and 51 production Chrome auth/PWA checks at 360/375/1280px passed with Webpack and disposable SQLite. Turbopack CSS worker failed before Chrome. Production still needs Vercel sign-in, confirmed Vercel/Turso targets and backup/restore verification. Android manifest and PWA proof passed locally. Signed Android build and fullscreen proof require production HTTPS. No push, migration or deployment.

### Files changed
- `src/server/auth/service.ts`
- `.ai/ledger.json`
- `.ai/progress.md`

---

## 2026-11-30 10:49 UTC — Phase P13: Production deploy on Vercel + Turso with release security review

**Status**: 🔄 in progress
**Next action**: Restore Vercel sign-in, identify the production Vercel project and Turso database, and complete production backup, migration and live rollout verification

### Notes
2026-11-30: User reported 313 Chrome tests passed in 14.9 minutes. Dashboard 141462 B gzip, 704 ms LCP, 71.7 ms TTFB; entry 149308 B gzip, 608 ms LCP, 71.5 ms TTFB. Both routes met the JavaScript and LCP budgets. Supplied output confirms the browser leg; other full-gate command output was not supplied. Production access and rollout verification remain open.

### Files changed
- `.ai/ledger.json`
- `.ai/progress.md`

---

## 2026-11-30 23:41 UTC — Phase P13: Verify uploaded vouchers before posting voucher-required expenses

**Status**: 🔄 in progress
**Next action**: Prove signed voucher PUT, HEAD and authorized GET against an isolated private R2 bucket, including mobile interruption and repeat submission, then close independent review.

### Notes
Advanced P13-S04 (a15b13b), P13-S06 (0c877b7) and P13-S07 (f4c83e8). Typecheck, lint, 61 targeted Vitest tests, 125 ledger checks and 39 Chrome tests at 360/375/1280 px passed using disposable SQLite and a fresh Webpack production build. Pending isolated R2 voucher proof, wider finance reconciliation and owner decision on per-account balances, plus staging recovery and real Android measurements. P13 stays open.

### Files changed
- `src/server/ledger/post.ts`
- `src/server/uploads/r2.ts`
- `e2e/entry.spec.ts`
- `src/server/reports/dashboard.ts`
- `src/server/ledger/pledge.ts`
- `e2e/reports.spec.ts`
- `src/server/admin/integrity.test.ts`

---

## 2026-12-01 00:34 UTC — Phase P13: Verify uploaded vouchers before posting voucher-required expenses

**Status**: 🔄 in progress
**Next action**: Load the isolated R2 environment and prove signed voucher PUT, HEAD, authorised GET and repeat submission against the private bucket, including the interrupted mobile path.

### Notes
Closed P13-S06 at 2aba90f after independent review. Daily cash book remains movement-only (D16). Loan reversal, pledge arrears and export cutoffs were reconciled. Added correlated cron telemetry for P13-S07 at 608c324; staging monitor is outstanding. Added preliminary P13-S08 trace. Passed typecheck, lint, targeted Vitest, 125 ledger smoke checks and 24 production Chrome tests (360/375/1280 px). P13-S04 still awaits isolated R2 configuration.

### Files changed
- `src/server/reports/reports.ts`
- `src/server/reports/pnl.test.ts`
- `src/server/ledger/pledge.ts`
- `src/app/api/reports/export/route.ts`
- `e2e/loans.spec.ts`
- `e2e/pledges.spec.ts`
- `e2e/reports-export.spec.ts`
- `src/server/admin/integrity.ts`
- `src/server/admin/integrity.test.ts`

---
