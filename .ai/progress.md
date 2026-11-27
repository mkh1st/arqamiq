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
