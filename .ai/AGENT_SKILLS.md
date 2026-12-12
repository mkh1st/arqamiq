# AGENT_SKILLS.md — Rules for AI Agents & Contributors

> Read in this order: [`CONTEXT.md`](./CONTEXT.md) → **this file** → [`LEDGER_RULES.md`](./LEDGER_RULES.md) (before any money code).
> When unsure, ask the human. Do not guess about money, permissions or tenancy.

## 0. Hard rules (never break these)
1. **Never write to `journal_entries` / `journal_lines` outside `src/server/ledger/`.** Use `postEntry()`.
2. **Never weaken, drop or bypass `src/db/triggers.sql`** to make a feature or test pass. If a trigger blocks you, your flow is wrong.
3. **Never query a tenant table without the tenant filter.** Use `tenantDb(ctx)`. IDs from the client are untrusted until loaded through it.
4. **Money is integer poisha.** No floats, no `parseFloat` on amounts, no `Number(x) * 100` without `toPoisha`.
5. **Authorise on the server** in every Server Action / Route Handler: `const ctx = await getCtx(); requireRole(ctx, …); assertWritable(ctx)`.
6. **Every mutation writes an audit log** (`audit(ctx, action, entity, before, after)`), in the same transaction.
7. **No hard deletes** of financial or master data. Use `is_active = 0`, reversal or void.
8. **No hard-coded UI strings.** Every user-visible string goes in `bn.json` and `en.json`.
9. **Never use `INSERT OR REPLACE` / `REPLACE INTO`.** It deletes conflicting rows and bypasses append-only guards unless `recursive_triggers` is on. Use `ON CONFLICT DO UPDATE`. Lint enforces it in `src/`.
10. Run `npm run typecheck` and `npm run test:ledger` before saying work is done. Schema change → `npm run db:generate`, and commit the migration.

## 1. Stack & coding standards
- **TypeScript strict** (`noUncheckedIndexedAccess` on). No `any`. Use `unknown` + zod at boundaries.
- **Validation**: every Server Action input is parsed with a **zod** schema in `src/server/**/schemas.ts`. Share the schema with the form (`react-hook-form` + `@hookform/resolvers/zod`).
- **Server Actions return** `{ ok: true, data } | { ok: false, code: string, fieldErrors? }`. Never throw to the client. Map `LEDGER:*` / `SECURITY:*` DB errors to `code`.
- **RSC by default.** Add `'use client'` only for interactivity. Keep client components small and leaf-level.
- **Data fetching**: in RSC through `src/server/reports/*` or the repo. No client-side fetching of tenant data except via Server Actions. Use `revalidatePath` / `revalidateTag` after mutations.
- **Naming**: files `kebab-case.tsx`; components `PascalCase`; DB columns `snake_case` mapped to `camelCase` TS fields; Server Actions are verbs (`postIncomeAction`).
- **Drizzle**: use the query builder. Raw `sql` only for aggregates or views, always parameterised (`sql\`… ${value}\``), never string concatenation.
- **Transactions**: anything touching more than one table for one business action uses `db.transaction(async (tx) => …)`. Pass `tx` down. Don't open nested transactions. libSQL: always start write transactions with `beginWrite(client)` from `src/db/pragmas.ts` (a write transaction; it also turns on `recursive_triggers`, because @libsql/client opens a fresh connection per transaction and a pragma set once is lost). A deferred transaction can read a stale admin count or balance.
- **Dates**: `src/lib/date.ts` → `todayDhaka()`, `toEntryDate(d)`. Never use `new Date().toISOString().slice(0,10)` for business dates (gives the UTC date).
- **IDs**: `ulid()`. Idempotency keys are generated on the client once per form mount and sent with the submit.
- **Errors/logging**: `console.error` with `{ tenantId, userId, action }`. Never log PINs, passwords, tokens or payment secrets.
- **Dependencies**: prefer the platform and the existing stack. Ask before adding any dependency over 20 KB gzip to client bundles.
- **Tests**: Vitest for pure logic (money, allocation FIFO, pro-rata goods, Bangla number-to-words). Ledger behaviour is tested against a real SQLite file with the migrations and triggers applied (pattern: `scripts/ledger-smoke.ts`). Playwright for the 3-step entry flow on a 360 px viewport.

## 1b. Authentication (src/server/auth, Better Auth 1.7)
- **Users are created and authenticated ONLY in `src/server/auth/service.ts`** (`signUp`, `signIn`, `signOut`, `getUser`); server actions are thin wrappers. The raw Better Auth routes `/api/auth/sign-up/email` and `/sign-in/email` are disabled (they would skip validation, mobile normalisation and rate limits). Never call `auth.api.signUpEmail` / `signInEmail` anywhere else.
- **Identity**: one person = one account however the number is typed. Always go through `parseIdentifier()` / `normalizeBdMobile()` (`src/lib/mobile.ts`); never compare raw strings. A mobile-only user has a hidden synthetic email (`<E.164>@phone.arqamiq.app`) that must **never** reach the UI, an e-mail or a log: use `PublicUser` (it nulls it), never the raw `users.email`.
- **Who is signed in**: `currentUser()` (`session.ts`) in Server Components/Actions. It returns null on any problem, including a misconfigured server (fail closed). Authorisation is always decided on the server.
- **Environment** is validated lazily by `readAuthEnv()` (first request, so `next build` needs no secrets): `BETTER_AUTH_SECRET` (32+ chars), `BETTER_AUTH_URL` (https in production), `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` (remote in production). Only a production build served on `localhost` may use http and a file database (e2e). Missing values throw; there are no insecure defaults.
- **Traps found while building it (do not reintroduce):**
  - Better Auth silently **disables its origin/CSRF check when `NODE_ENV=test`**; `createAuth` pins `disableOriginCheck: false` and `disableCSRFCheck: false`.
  - `disabledPaths` closes HTTP routes only; `auth.api.*` still works server-side.
  - Better Auth's rate limiter covers **HTTP requests only**, not server-side `auth.api` calls: our own atomic limiter (`limiter.ts`, table `rate_limits`, keys are HMAC-hashed) protects sign-in/sign-up. Limits: 5 attempts / 15 min per account, 60 / 15 min per IP, 10 sign-ups / hour per IP.
  - `x-forwarded-for` is set by the platform on Vercel but is client-controlled elsewhere: off Vercel the per-IP limits can be bypassed (per-account limits still hold).
  - Privilege flags (`isSuperAdmin`, `isActive`) are `input: false`; never add them to a sign-up body.
  - Sign-in revokes the session the browser arrived with (fixation) by deleting it directly, never via `signOut` (its cookie-clearing header would undo the new cookie).
  - Unverified e-mails exist (no e-mail delivery yet): invitations and recovery must never trust them.
- Cookies: `aq.session_token`, HttpOnly, SameSite=Lax, 30 days, Secure (and `__Secure-` prefixed) on https; no cookie cache, so logout and deactivation take effect immediately.

## 1c. Tenancy and data access (src/db/repo, src/server/auth/ctx.ts)
- **Every tenant page, layout, Server Action and Route Handler starts with `const ctx = await getCtx(slug)`** (`@/server/auth/ctx`). Not signed in -> login redirect. Signed in but not an active member -> **404, never 403** (unknown tenant, someone else's tenant, invited/disabled membership, deactivated user and a non-member Super Admin are indistinguishable). `sessions.active_tenant_id` is never used for authorisation. The context is frozen.
- **All tenant data goes through `tenantDb(ctx)`**: `select(table, where?)`, `get`, `require`, and `write(fn)`. Application code never imports the schema or the db: it names tables via `tables.*` from `@/db/repo` (lint enforces: `@/db/repo` is the only allowed import).
  - Reads always carry `tenant_id`; an extra `where` is parenthesised and AND-ed, so it can only narrow.
  - **Every id that comes from a request (fundId, headId, donorId, ...) is loaded with `tdb.require(table, id)` before use.** A foreign key proves a row exists, not that it belongs to this tenant.
  - `insert` forces `tenant_id`; `update` matches id AND tenant and cannot change `id`/`tenantId`.
  - **There is no delete.** Master data is deactivated (`is_active = 0`), money is reversed (rule 7).
  - **Money and approval tables are read-only here** (`LEDGER_OWNED` in `tables.ts`: journal entries/lines, ledger accounts, receipts, sequences, pledge allocations, interfund transfers, inventory, period locks, payment intents, impersonation sessions). Only `src/server/ledger` services write them, via `createTenantDb(ctx, deps, { ledgerWriter: true })`.
  - A **suspended tenant** can be read but every write throws `TenantError('TENANT_SUSPENDED')` (fail closed).
- **A new table with a `tenant_id`** must be added to `tables` in `tables.ts` (a test fails otherwise). A nullable `tenant_id` needs an entry with a reason in `EXEMPT_TABLES` and a dedicated repo function (`goods_units`, `audit_logs`). `donor_sessions` and `feedback_votes` have no tenant column: reach them through their donor/feedback row.
- **Writes** use `tdb.write(fn)` = `withWrite()` (D14): one transaction, pragmas on, rollback on throw, writers queued per client. It is not re-entrant (nested call throws). Never `.transaction()` / `.batch()` (lint). Do the whole business action in one callback.
- **The client** comes from `createDbClient()` (`src/db/client.ts`): for a local file it retries SQLITE_BUSY for up to 5 s (a second process such as a test or db:studio holds the lock; a failed BEGIN poisons the connection for COMMIT, so it reconnects before each retry). Remote Turso is untouched.
- The lint rules are themselves tested (`src/db/repo/lint-guard.test.ts`, via ESLint's API on virtual files): if you change `eslint.config.mjs`, that test tells you whether a guard weakened.

## 1d. Authorisation and audit (src/server/auth/rbac.ts, src/server/audit.ts)
- Every Server Action: `getCtx(slug)` -> `requireRole(ctx, 'cashier')` and/or `requireCan(ctx, 'entry.reverse', entity)` -> `assertWritable(ctx)` -> one `tdb.write(async (w) => { ...mutation...; await audit(w, ctx, {...}) })`. All three guards throw `AuthzError` (`FORBIDDEN | READ_ONLY | TENANT_SUSPENDED`): map it to a result code, never to a stack trace.
- The CONTEXT §5 matrix is `MATRIX` in rbac.ts (data). **Unknown capability, unknown role, or a missing entity field = deny.** A new capability is a new key there plus a row in `EXPECTED` in rbac.test.ts (a test fails if they diverge).
- Conditional rules read the `Entity` you pass: collector income/goods need `headId` + `assignedHeadIds` (load `member_head_scopes` through tenantDb), income also `entryDate` (today, Asia/Dhaka); cashier reverse needs `createdBy` + `postedAt` (own entry, same Dhaka day); collector receipts need `createdBy`. Forget a field and the answer is "no".
- `audit(w, ctx, ...)` takes the writer from `tdb.write`: the row commits or rolls back with the change (a failing audit insert rolls the change back). Never open a second transaction for it. Values pass through `redact()` (password/pin/token/secret/cookie keys become `[redacted]`), but do not rely on it: do not put secrets in payloads.
- Tenantless events (auth) use `auditPlatform(db, userId, ...)`; it logs and swallows its own errors so an audit outage cannot lock people out. Identifiers go in as an HMAC (`limitKey`), never raw. Lockout writes ONE row when the limit trips, not one per blocked attempt.

## 1e. Creating an institution (src/server/tenants, src/db/seed.ts)
- `createInstitution(deps, user, input, locale)` is the ONLY place a tenant is created: tenant + `inst_admin` membership + `seedTenant` + audit row in ONE `withWrite`. It is a separate step after sign-up (invited staff sign up without creating an institution). Never create tenant rows anywhere else, never seed outside that transaction.
- `seedTenant(tx, tenantId)` is idempotent (ON CONFLICT DO NOTHING on natural keys, check-then-insert for the cash box) and never overwrites edited names. New default funds/heads/sub-types go in `SEED_*` in `src/db/seed.ts` with `name` + `nameBn`. Ledger accounts are NOT seeded: `postEntry` creates them on first use.
- The idempotency key lives in `tenants.settings.signupKey` and is checked inside the transaction, scoped to the creator. Slugs: ASCII only, `RESERVED_SLUGS` never handed out (checked twice), `-2`, `-3` on collision. Rate limit 5 per hour per person.
- `src/server/tenants/**` is an allowed db zone in `eslint.config.mjs` (a test covers it): keep it to tenant provisioning.

## 2. Bangla / English i18n
- Library: **`next-intl`**. Locales: `bn` (default), `en`. Routes: `/[locale]/…`. Messages: `src/i18n/messages/{bn,en}.json`.
- **Keys are namespaced and semantic**: `entry.fund.label`, `errors.ledger.NEGATIVE_BALANCE`, `report.headwise.title`. Add both locales in the same commit. CI fails on missing keys.
- **Database content is bilingual where users type names**: `name` (required; whatever the user typed) + optional `name_bn`. Display `locale === 'bn' ? (nameBn ?? name) : name`, using the helper `displayName(row, locale)`.
- **Numbers & money**: `formatTaka(poisha, locale)` → `৳` + an Intl *decimal* (`bn-BD` for Bangla digits, `en-IN` for ASCII digits), formatted from an exact decimal string: `৳১২,৩৪,৫৬৭.০০` / `৳12,34,567.00`. Do not use Intl's `style: 'currency'` for BDT: `bn-BD` puts the symbol after the number and `en-BD` groups in thousands. `toPoisha()` accepts both forms back (round trip tested).
- **Input**: accept both Bangla (০-৯) and ASCII digits. Normalise with `normalizeDigits()` before `toPoisha()`.
- **Dates**: `Intl.DateTimeFormat('bn-BD', { dateStyle: 'medium', timeZone: 'Asia/Dhaka' })`. Month names for the pledge matrix come from Intl, not from hard-coded arrays.
- **Amount in words** (receipts): `src/lib/bn-words.ts` → `"এক লক্ষ পঁচিশ হাজার টাকা মাত্র"` (Bangla uses lakh/crore). English: `"One Lakh Twenty-Five Thousand Taka Only"`.
- **Fonts**: **Hind Siliguri** (UI; 400/500/600), self-hosted woff2 in `src/fonts/` (SIL OFL) via `next/font/local` in `src/app/fonts.ts`: no Google fetch at build or run time. Bengali and Latin are separate families with `unicode-range`, so only the script on the page is downloaded. System Noto Sans Bengali is only a fallback. `next/font` needs literal options (no helper functions). PDFs embed **Noto Sans Bengali** (TTF subset under `public/fonts/`). Set `lang="bn"` on `<html>` for correct shaping.
- **Plural/gender**: use ICU messages (`{count, plural, …}`). Bangla rarely changes form, but keep ICU for English.
- **Never** concatenate translated fragments (`t('a') + name + t('b')`). Use placeholders: `t('receipt.thanks', { name })`.
- Accounting terms glossary (use consistently):

| en | bn |
|---|---|
| Fund | তহবিল |
| General / Miskin / Fatiha Fund | সাধারণ / মিসকিন / ফাতিহা তহবিল |
| Income head / Expense head | আয় খাত / ব্যয় খাত |
| Sub-type | উপখাত |
| Donation / Pledge | দান / প্রতিশ্রুতি |
| Goods (in-kind) | পণ্য |
| Transfer | তহবিল স্থানান্তর |
| Receipt | রসিদ |
| Balance | জমা / ব্যালেন্স |
| Paid / Partial / Unpaid | পরিশোধিত / আংশিক / বকেয়া |
| Void | বাতিল |
| Collector | আদায়কারী |
| Cashier | ক্যাশিয়ার |

## 3. Client-side image & PDF compression
All uploads (voucher photos, bank slips, goods photos, logos) are **compressed in the browser before upload**. The server rejects anything over 500 KB (DB CHECK on `attachments.size_bytes`), and the target is **< 100 KB**.

**Images**: `src/lib/compress.ts`
```ts
import imageCompression from 'browser-image-compression'; // dynamic import() at call site
export async function compressImage(file: File): Promise<File> {
  return imageCompression(file, {
    maxSizeMB: 0.1,            // 100 KB target
    maxWidthOrHeight: 1600,    // receipts/slips stay legible
    fileType: 'image/webp',
    initialQuality: 0.8,
    useWebWorker: true,
    preserveExif: false,       // strip GPS/EXIF (privacy)
  });
}
```
- Accept `image/*` with `capture="environment"` on mobile (opens the camera directly).
- HEIC from iPhones: if the browser can't decode it, show "ছবিটি JPG/PNG হিসেবে দিন".
- Logos: 512×512 max, WebP, < 50 KB.

**PDFs** (uploaded bank statements/slips):
- If ≤ 300 KB, upload as-is.
- If larger, render the first 3 pages with `pdfjs-dist` to canvas at 1.5× scale and export each as WebP (≤ 100 KB per page). Store as image attachments plus a note. Over 3 pages → ask the user to upload only the relevant page.
- Never upload password-protected PDFs: detect, then show an error.

**Upload flow**: compress → `POST /api/upload/presign` (server checks tenant, role, mime ∈ {image/webp, image/jpeg, image/png, application/pdf}, size) → browser `PUT` to R2 → Server Action saves the `attachments` row (key must start with `${tenantId}/`). Key format: `${tenantId}/${yyyy}/${mm}/${ulid}.webp`.

**Generated PDFs** (receipts/reports) are built on the client with `pdfmake`, lazy-loaded, using a subsetted Bangla font. Receipt PDFs should stay < 60 KB.

## 4. Mobile-first component conventions
- **Design at 360 px first**, then `sm:` (640) / `md:` (768) / `lg:` (1024) for enhancements. Never design desktop first and squeeze it down.
- **Layout primitives** (`src/components/layout/`): `AppShell` (app bar + content + `BottomNav`), `StickyActionBar` (bottom, `pb-[env(safe-area-inset-bottom)]`), `BottomSheet` (shadcn `Drawer`/vaul) for pickers and confirmations. On mobile, **use bottom sheets instead of centered modals**.
- **Touch**: min `h-12` (48 px) for inputs/buttons and `min-h-11 min-w-11` for icon buttons, with `gap-2`+ between targets. Add `active:` states (no hover-only affordances).
- **Inputs**: font-size ≥ 16 px (`text-base`). Amount fields use `inputMode="decimal"`, mobile fields `inputMode="tel"` with `+880` prefix handling. Put labels above fields, never placeholder-only.
- **Selectors**:
  - Fund → `FundPills` (horizontal scroll, `role="radiogroup"`, default GF).
  - Taka/Goods → `ModeToggle` (segmented, 2 options).
  - Head/Sub-type → `ChipGrid` (recent first), with search when there are > 12 items.
  - Donor → `DonorCombobox` (search name/mobile/Donor ID, plus "নতুন দাতা" quick-add sheet).
- **Lists**: card rows on mobile (amount right-aligned, tabular figures `tabular-nums`). Tables only from `lg:`. Virtualise lists over 100 rows. Use infinite scroll with a "আরো দেখুন" fallback button.
- **Money display**: `<Money value={poisha} kind="income|expense|transfer" />`. Colour + sign + icon, with `tabular-nums`.
- **Feedback**: `sonner` toasts for success. Show errors inline next to the field, plus a toast for server errors. Use `aria-live="polite"` for async status.
- **Loading**: `loading.tsx` skeletons per route. Disable the submit button and show a spinner while posting, and use the idempotency key so a double-tap is harmless.
- **Accessibility**: WCAG 2.1 AA, focus visible, every icon button has an `aria-label` (translated), colour is never the only signal.
- **Impersonation**: `ImpersonationBanner` is rendered by `AppShell` whenever `ctx.impersonation` is set. It cannot be hidden.
- **Performance**: no client component imports `exceljs`/`pdfmake`/`pdfjs`/`browser-image-compression` statically. Images use `next/image` with explicit sizes.

## 4b. Content-Security-Policy (src/proxy.ts, src/lib/csp.ts)
Every page response carries a strict, per-request-nonce CSP (browser-tested in `e2e/csp.spec.ts`). What that means when you code:
- **No inline scripts, no inline event handlers (`onclick="..."`), no `eval`/`new Function`.** Use React handlers and modules. Next stamps its own inline scripts with the nonce automatically.
- **No inline `style="..."` in server-rendered HTML.** Use Tailwind classes. A `style={{}}` prop on a Server Component becomes a blocked style attribute. If a library truly needs one, relax `style-src-attr` in `buildCsp` on purpose, with a test, never `'unsafe-inline'` on scripts.
- **Pages render per request** (the layout calls `await connection()`): a static page cannot carry a fresh nonce. Do not add `generateStaticParams`/`export const dynamic = 'force-static'` to routes under `[locale]`.
- **New external origins** (R2 images, a payment host) are added in `buildCsp` only through the validated option, e.g. `CSP_IMG_ORIGINS`. No wildcards. Web Workers (image compression) need `worker-src 'self' blob:`; a form posting to a provider needs it in `form-action`. Add the directive, a unit test and a browser test together.
- Roll out risky CSP changes with `CSP_REPORT_ONLY=1` first.
- Browser tests that attack the page must inject markup into the response (`page.route`). `page.evaluate()` is exempt from script CSP and proves nothing.

## 5. Ledger coding checklist (copy into your PR description)
- [ ] Uses `postEntry()` / `reverseEntry()` / `transfer()` / goods & pledge services. No direct inserts.
- [ ] Amounts in poisha. Lines balance. Fund and head taken from the resolved account.
- [ ] Idempotency key passed from the client.
- [ ] Role + head scope + `assertWritable` checked.
- [ ] Audit row written in the same transaction.
- [ ] Receipt issued where applicable (income, goods receipt).
- [ ] New `LEDGER:*` codes have bn/en messages.
- [ ] `npm run test:ledger` passes, and new invariants have a test case.

## 6. Git & workflow
- Conventional commits (`feat(entry): …`, `fix(ledger): …`). One concern per PR.
- Schema change = `schema.ts` + generated migration + (if needed) a `triggers.sql` update + a LEDGER_RULES update + a smoke test case, all in the same PR.
- Never commit `.env*`, `*.db`, or real donor data. Seeds use fake Bangla names.
