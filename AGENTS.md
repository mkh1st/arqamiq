# AGENTS.md — ArqamiQ (all AI agents: Claude Code, Codex, Antigravity, others)

`CLAUDE.md` and `GEMINI.md` only import this file. Edit rules here, nowhere else.

## 1. Session start (every session, every agent)
1. Read `.ai/ledger.json` (source of truth), then `.ai/CONTEXT.md`.
2. Announce:
   ```text
   📂 Project: {ledger.project}
   📊 Phase {ledger.current_phase} — task: "{ledger.current_task.title}"
   ⏭️  Resuming: {ledger.current_task.next_action}
   ```
3. Before writing code, read `.ai/AGENT_SKILLS.md`. Before any money code, also read `.ai/LEDGER_RULES.md` (the accounting rules; it is not the task ledger). Read the current step's `refs` too.

## 2. Ledger rules (hard)
- `.ai/ledger.json` is the source of truth. If it disagrees with `.ai/progress.md`, the ledger wins.
- Item schema, invariants and how to add a step: `.ai/protocols/ledger-schema.md`.
- **Task done** → follow `.ai/protocols/ledger-update.md`: flip `done`/`status`, set `completed_at`, move `next: true` to the next open item, update `current_phase` + `current_task`, then run `node .ai/trigger-ledger-update.cjs --task-done`. Never skip this.
- After any hand edit of the ledger, run `node .ai/trigger-ledger-update.cjs --validate`. It writes nothing.
- **Never write `.ai/progress.md`** unless the user says "save progress" (or similar). Then run `node .ai/trigger-ledger-update.cjs --append-progress --notes="…" --files="a,b"`. Never edit it by hand unless the user orders a direct edit.
- Never delete or reorder todo items. Append only (new step = next free id at the end of its phase).
- Small out-of-plan fixes → a dated line in the current step's `notes`. Big new scope → a new step + a `change_requests` entry; ask the user.
- Never install hooks, cron jobs or automation that runs the ledger script on its own.
- Never end or compress a session while there is unsaved work. Suggest a save first.
- No ledger yet, or a rewrite? → `.ai/protocols/bootstrap.md`.
- Context at 95%: stop and print the save command from `.ai/protocols/ledger-update.md` ("Context window pressure"). At 99%: stop and run nothing.

## 3. Project hard rules (summary: full text in `.ai/AGENT_SKILLS.md` §0)
- Only `src/server/ledger/` writes `journal_entries`/`journal_lines`, via `postEntry()`.
- Never weaken `src/db/triggers.sql` to make something pass.
- Every tenant query goes through `tenantDb(ctx)`. Every Server Action runs `getCtx` + `requireRole` + `assertWritable`.
- Money is integer poisha (`src/lib/money.ts`). Business dates are Asia/Dhaka (`src/lib/date.ts`).
- Every mutation writes an audit row in the same transaction. No hard deletes. No hard-coded UI strings (bn + en).
- Before calling work done: `npm run typecheck`, `npm run lint` and `npm run test:ledger`. Any UI change also needs a Playwright browser test in `e2e/` (`npm run test:e2e`: real Chrome, production build, 360 / 375 / 1280 px). Reading code or a green typecheck is not proof a page works. If the schema changed: `npm run db:generate` and commit the migration.

## 3b. Git, commits and pushes (user's rule, 2026-11-24)
- **Two gate levels:**
  - **After each STEP** (P2-S02, P2-S03, ...): `npm run typecheck`, `npm run lint`, then **only the targeted tests for that step**: `npx vitest run <paths touched>` and, if it has UI or a user-visible flow, **only its browser proof**: `npx playwright test e2e/<spec>.spec.ts` (real Chrome, production build). Plus the ledger smoke test (`npm run test:ledger`) when `src/db` changed. Do not run the whole suite per step.
  - **After each PHASE** ("mother phase": P1, P2, P3, ...) and before any push: the full gate `npm run verify` (typecheck, lint, all unit + integration tests, i18n check, ledger smoke test, the whole browser suite). A phase is not closed until it is green.
- **Commit locally after each finished step** (conventional commit message, one concern), once its targeted tests and browser proof pass. Never commit secrets, `.env*`, `*.db`, `-wal`/`-shm` files.
- **Do NOT push after each step or phase.** Pushing triggers a Vercel build, and deploy/build minutes are limited. Push only when the user asks, in batches.
- **Before any push**: run the full `npm run verify` on the exact tree being pushed and show the browser proof (test counts, and for UI changes a look at it in the browser at 375px). If anything fails, fix it first; never push a red tree.
- Check what a push would build: `git log origin/main..HEAD --oneline`.
- The repo-local git identity is the GitHub no-reply address (the account blocks pushes that expose a private email). Do not change it.

## 4. Testing
Tiers T1–T5 and the security checklist follow the user's global standard: T1 changed tests, T2 impact set, T3 parallel full run, T4 one real-stack journey on a throw-away DB, T5 serial full run before review or release.
Never run tests or migrations against a shared or production database.

**Parallel-run exclusion list** (files that must run serially): none yet.
