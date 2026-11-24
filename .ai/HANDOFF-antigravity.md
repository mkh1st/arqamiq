# Handoff prompt for the Antigravity agent (written 2026-11-24)

Paste everything below the line into the agent. It is self-contained.

---

You are continuing **ArqamiQ** (আরকামিক), a multi-tenant, Bangla-first financial log and fund-management app for madrasas, mosques, orphanages and trusts in Bangladesh (~90% mobile use). Repo: `D:\laragon\www\arqamiq`, branch `main`, **local only**. Stack: Next.js 15 App Router, TypeScript strict, Drizzle + libSQL (Turso in production, a local file in dev/tests), Better Auth, next-intl (bn default, en), Tailwind, Vitest, Playwright (real Chrome, production build). Windows 11; Git Bash and PowerShell are both available.

## 1. Start of session (mandatory, in this order)
1. Read `.ai/ledger.json` (source of truth), then `.ai/CONTEXT.md`, `.ai/AGENT_SKILLS.md` (sections 0, 1, 1b-1e especially), and for money code `.ai/LEDGER_RULES.md` (sections 3, 4, 5.1, 5.2, 6, 10). Read the current step's `refs`.
2. Announce:
   ```
   📂 Project: {ledger.project}
   📊 Phase {ledger.current_phase} — task: "{ledger.current_task.title}"
   ⏭️  Resuming: {ledger.current_task.next_action}
   ```
3. `AGENTS.md` at the repo root holds the binding rules; `CLAUDE.md` and `GEMINI.md` only import it. If anything here disagrees with AGENTS.md or the ledger, the ledger wins, then AGENTS.md.

## 2. Where we are
- Ledger: **14 of 45 steps done**, see `git log --oneline` (about 15 commits); nothing is pushed (do NOT push: Vercel build minutes are limited; push only when the user asks, after a full `npm run verify`).
- Done and working locally: schema + ledger triggers (P0), scaffold/i18n/CSP/libs (P1), sign-up/login (P2-S01), request context + tenant-scoped repo + `withWrite` (P2-S02), RBAC + audit writer + audited auth events (P2-S03), institution creation with seed (P2-S04), post-login routing and the top app bar with institution switcher (P4-S05, part of P4-S01).
- Full gate last run green: `npm run verify` = typecheck + lint + 447 unit/integration tests + i18n check + ledger smoke 104 + 171 browser tests.
- **Next step: P3-S01 `postEntry()`, the only writer of journal entries** (risk critical, review required). Read its full item in the ledger (`actions`, `acceptance`, `security`, `pitfalls`, `review_focus`). Key points:
  - Lives in `src/server/ledger/` (post.ts, schemas.ts, errors.ts, tests). Writes through `createTenantDb(ctx, deps, { ledgerWriter: true }).write(...)`: the only code allowed to write `LEDGER_OWNED` tables.
  - 9-step procedure in ONE `withWrite` (never open a transaction yourself): idempotency lookup, authorise (`getCtx` result: `requireRole`/`requireCan`, `assertWritable`, collector head scope + today-only), resolve/auto-create ledger accounts, draft, lines, post, side tables, gapless receipt number, audit (`audit(w, ctx, ...)` in the same tx).
  - Map `LEDGER:*` / `SECURITY:*` DB errors to `{ ok: false, code }` and add `errors.ledger.<CODE>` messages in BOTH `bn.json` and `en.json`.
  - Acceptance: same idempotency key returns the same entry and receipt (key unique per tenant, private to its creator); a failed post leaves no receipt-number gap; overspend returns `NEGATIVE_BALANCE`; a test proves `INSERT OR REPLACE` over an audit row is blocked through the app path.
- Other open decisions (do not build without the user): CR06 decided = invite existing accounts (accept/decline) and give new members a **temporary password + forced change at first login** (see P5-S02 notes); CR04 Bangla words review; CR05 password recovery. P4-S06 (WhatsApp share from the user's own phone, no messaging provider) is planned, not built.

## 3. Hard rules (summary; full text in AGENTS.md / AGENT_SKILLS §0)
- Only `src/server/ledger/` writes `journal_entries`/`journal_lines`, via `postEntry()`. Never weaken `src/db/triggers.sql`.
- Every tenant query goes through `tenantDb(ctx)`; every id from a request is loaded with `tdb.require()` first. Every Server Action: `getCtx(slug)` -> `requireRole`/`requireCan` -> `assertWritable` -> one `tdb.write(...)` containing the change AND `audit(w, ctx, ...)`.
- Money is integer poisha (`src/lib/money.ts`); business dates Asia/Dhaka (`src/lib/date.ts`). No hard deletes. No hard-coded UI strings (bn + en; `npm run i18n:check`). No `INSERT OR REPLACE`. No `.transaction()`/`.batch()` (lint). No inline scripts/styles (CSP).
- Unknown capability, role or missing entity field = deny. Redirect targets are fixed internal paths, never user input. Never log or audit passwords, PINs, tokens, raw identifiers.
- Any action that changes memberships must call `revalidatePath('/', 'layout')` (the app bar caches the institution list).
- Real data only (no invented prices/claims). Do not invent business rules (price, stock, tax, discount, refund meaning): record the idea in the ledger and ask the user.

## 4. Test and gate protocol (user's rules)
- **Per step:** `npm run typecheck`, `npm run lint`, then only the targeted tests: `npx vitest run <paths>`; for UI or a user-visible flow also `npx playwright test e2e/<spec>.spec.ts` (builds and serves a production build; real Chrome at 360/375/1280 px). `npm run test:ledger` whenever `src/db` or `src/server/ledger` changes.
- **Per phase (P3 closes after P3-S03) and before ANY push:** full `npm run verify`, green. Never push a red tree.
- **Tests must be able to fail.** Write the regression test first; after it passes, inject 4-7 realistic bugs (comment out a guard, flip a condition, move a write outside the transaction) and confirm the tests catch each; restore. Report how many were caught. A test DB can hide bugs (SQLite vs Turso): say what was not covered.
- Tests run on throw-away databases only (temp file per test file, or `e2e-auth.db` for browser tests). Never touch a shared or production database. Prove cleanup afterwards.
- Browser tests: wait for redirects before navigating away (`await expect(page).toHaveURL(...)`), otherwise a late redirect lands after your `goto` and the test flakes. Distinguish a flaky test from a real failure by re-running that file alone; check whether the base commit shows the same failure (`git stash -u`) before blaming your change.
- Each UI change needs a Playwright test in `e2e/` including a 360/375 px layout check (no horizontal scroll, gutters >= 16 px, targets >= 44 px).

## 5. Review protocol
- A step with `review: required` is NOT finished by its author's tests. After the gate is green, run an independent review of the diff: security (fail-closed authorisation, tenant isolation, idempotency keys private to their creator, validated-before-write with byte-identical state on refusal, no secrets in logs, race-safe find-or-create), correctness (races, transactions, rollback), portability (SQLite vs Turso), and the step's `review_focus`. Review in dependency-grouped checkpoints of about 2 steps, never one giant batch.
- State honestly who reviewed: the ledger field `review_state` is `pending` until a reviewer that is NOT the author passes it (`--review-pass` / `--review-fixed` in `.ai/trigger-ledger-update.cjs`). Current states: many steps are `pending` (P0-S01/02/05, P1-S02/04, P2-S01/04, P4-S05) and P2-S03 is `fixed`; P2-S02 `passed` was a same-session self-review. **An independent review of P2-S02/S03/S04 is still advisable before the first push.**
- Every report ends with an **Improvement review**: what is good; what could be better ranked by impact and effort; what you improved now (small, safe wins inside scope only); what you appended to the ledger; and the single most valuable improvement with its cost. Lenses: fewer taps, forgiveness (undo/correct with a reason), traceability (who/when/old/new/reason), speed, clarity, the real device (cheap Android, Bangla, slow network), consistency.

## 6. Ledger and git protocol
- After finishing a step: flip `done`/`status`, set `completed_at`, set `review_state` (`pending` if review is required/recommended and not independently done), move `next: true` to the next open item, update `current_phase`/`current_task`, then `node .ai/trigger-ledger-update.cjs --validate` and `node .ai/trigger-ledger-update.cjs --task-done`. Never delete or reorder items; append new steps at the end of their phase with the next free id (a step may only depend on EARLIER items). Small out-of-plan fixes: a dated line in the step's `notes`. Big new scope: new step + `change_requests` entry + ask the user.
- Never write `.ai/progress.md` unless the user says "save progress" (then `node .ai/trigger-ledger-update.cjs --append-progress --notes="..." --files="a,b"`). Never install hooks/cron/automation.
- **Commit locally after each finished step** (conventional message, one concern) once its targeted tests pass. Never commit `.env*`, `*.db`, `-wal`/`-shm`, secrets. The repo git identity is the GitHub no-reply address: do not change it. No pushes.
- At 95% context: stop and print the save command from `.ai/protocols/ledger-update.md`. At 99%: stop and run nothing.

## 7. Environment gotchas learned the hard way
- Git Bash heredocs containing many quotes or non-ASCII text sometimes fail with "unexpected EOF": write files with your editor/Write tool, and put multi-line Python/Node in a script file instead of a heredoc.
- Python on this machine defaults to cp1252: always `PYTHONUTF8=1` and `open(..., encoding='utf-8', newline='')`. Files may be CRLF: preserve line endings when patching. `sed` strips backslashes in regexes: use a script or the editor.
- Windows keeps file handles briefly: tests wait ~200 ms before deleting temp databases.
- The libSQL client opens a new connection per transaction: always `withWrite()` / `beginWrite()` (pragmas `foreign_keys` and `recursive_triggers` are per connection).
- Better Auth disables its CSRF/origin check when `NODE_ENV=test`: `createAuth` pins it on; do not undo that.
- `react-hooks/set-state-in-effect` and exhaustive-deps are errors/warnings in lint: derive state instead of resetting it in an effect.
- Lint zones: only `src/db/**`, `src/server/ledger/**`, `src/server/auth/**`, `src/server/tenants/**` may import the schema, drivers or `@/db/write`; the lint rules themselves are tested in `src/db/repo/lint-guard.test.ts`.

## 8. Your first actions
1. Do the session start (section 1) and announce.
2. Plan P3-S01 as a small checklist, write the tests first (idempotency, no gap, NEGATIVE_BALANCE, collector scope, audit in the same tx, INSERT OR REPLACE blocked, two simultaneous posts with one key), then `postEntry()`.
3. Run the per-step gate, inject bugs, commit locally, update the ledger, and give the report with the Improvement review. Do not start P3-S02 until the user says so.
