# CONTEXT.md — ArqamiQ System Context

> **ArqamiQ — Intelligent Ledger for Modern Institutions** (আরকামিক)
> A multi-tenant, Bangla-first financial log and fund-management app for madrasas, mosques, orphanages, schools and trusts in Bangladesh. **~90% of usage is on mobile.**
>
> Companion docs: [`AGENT_SKILLS.md`](./AGENT_SKILLS.md) (how to code here) · [`LEDGER_RULES.md`](./LEDGER_RULES.md) (accounting law) · [`src/db/schema.ts`](../src/db/schema.ts).

## 1. Product in one paragraph
An institution signs up (name, mobile, address, email). It gets three default funds: **General (GF)**, **Miskin (MF)** and **Fatiha (FF)**. It can add unlimited custom funds, plus **income heads (আয় খাত)** and **expense heads (ব্যয় খাত)**, each with sub-types. Cashiers and collectors record cash or **in-kind goods (পণ্য)** in three taps and send a **digital receipt** over WhatsApp. Donors can make **monthly or yearly pledges** and check their paid/unpaid matrix with a Donor ID + PIN. Admins move money between funds with a recorded reason, then pull fund-wise and head-wise reports as Excel or PDF in Bangla. A **Super Admin** runs the platform, reads feedback and can impersonate institution users under strict audit.

## 2. Confirmed decisions

| Topic | Decision |
|---|---|
| Hosting | **Vercel** (Hobby → Pro when commercial) |
| Database | **Turso (libSQL/SQLite)** + **Drizzle ORM**. One shared DB with `tenant_id` isolation |
| Files | **Cloudflare R2** (S3 API, presigned PUT from browser). Free 10 GB, no egress fees |
| Framework | **Next.js 15 App Router**, TypeScript strict, React Server Components + Server Actions |
| UI | Tailwind CSS v4 + shadcn/ui (Radix) + lucide icons, mobile-first |
| Auth (staff) | **Better Auth** (Drizzle adapter): email/mobile + password, sessions in DB |
| Auth (donor) | **Donor ID + 6-digit PIN** (no SMS cost). Separate `donor_sessions` |
| i18n | `next-intl`, locales `bn` (default) & `en` |
| Fiscal year | **Calendar Jan–Dec** |
| Offline | **Online-only in v1.** Schema is ready for offline later (ULIDs, idempotency keys) |
| Android | **TWA (Trusted Web Activity) built with Bubblewrap** from the PWA |
| Overdraft | Blocked. Per-fund opt-in, audited |
| Goods | Valued at estimated value on receipt (inventory). Gain/loss when sold. Unvalued = memo only |
| Transfers | Single admin. Maker-checker only when the source fund is restricted |
| Impersonation | Read-only by default. Write mode needs explicit elevation + reason. Max 30 min |

### Why this stack
- **Turso/SQLite**: relational integrity and **triggers** for ledger invariants, plus interactive transactions (the posting procedure needs them). Generous free tier, edge read replicas close to BD users, and the same SQL dialect as a future on-device SQLite for offline mode.
- **Vercel**: zero-config Next.js, preview deploys per PR, image optimisation. Server Actions run in the Node runtime (needed by `@libsql/client` and the PDF/Excel libs).
- **R2**: receipts and voucher photos are tiny (< 100 KB after compression), and R2 has no egress fees, so images stay cheap even when served to many viewers.
- **TWA over Capacitor**: one codebase, updates ship with the web app, and the APK is tiny (~1 MB). Revisit Capacitor only if native APIs (Bluetooth thermal printer) become essential.

## 3. Architecture

```mermaid
flowchart LR
  subgraph Client["Phone / Browser"]
    PWA["Next.js PWA (RSC + client islands)"]
    TWA["Android TWA shell"] --> PWA
    CMP["browser-image-compression / pdf.js"]
  end
  PWA -->|"Server Actions / Route Handlers"| V["Vercel (Node runtime)"]
  V -->|"libSQL"| T[("Turso DB")]
  PWA -->|"presigned PUT"| R2[("Cloudflare R2")]
  V -->|"sign URLs"| R2
  BK["bKash / Bangla QR / Bank"] -->|"webhook"| V
  CRON["Vercel Cron (nightly)"] --> V
```

### Folder layout (target)
```
src/
  app/
    [locale]/
      (public)/            landing, signup, receipt/[token] (public share), donor login
      (app)/t/[slug]/      tenant workspace (staff)
        page.tsx           dashboard (fund balances)
        entry/             3-step entry flow
        transactions/  donors/  pledges/  goods/  transfers/  reports/  settings/
      (donor)/d/           donor portal
      (admin)/admin/       super admin: tenants, feedback, impersonation, health
    api/
      webhooks/bkash/  cron/integrity/  upload/presign/
  server/
    auth/        better-auth config, getCtx(), requireRole()
    ledger/      post.ts (THE ONLY writer), reverse.ts, transfer.ts, goods.ts, pledge.ts
    reports/     queries returning plain DTOs
    payments/    bkash.ts, banglaqr.ts, reconcile.ts
    audit.ts
  db/
    schema.ts  triggers.sql  migrate.ts  seed.ts
    repo/      tenantDb(ctx) — tenant-scoped query helpers
  components/
    ui/        shadcn primitives
    entry/  receipt/  fund/  layout/ (BottomNav, AppBar, ImpersonationBanner)
  lib/       money.ts, date.ts (Asia/Dhaka), ulid.ts, compress.ts, pdf/, xlsx/
  i18n/      messages/bn.json, messages/en.json, request.ts
drizzle/     generated migrations
scripts/     ledger-smoke.ts
.ai/         you are here
```

## 4. Multi-tenancy & data isolation

1. **Shared database, row-level tenancy.** Every tenant-owned table has `tenant_id NOT NULL`. Global tables: `users`, `sessions`, `auth_accounts`, `verifications`, `goods_units` (system rows), `feedback_votes`.
2. **Request context.** `getCtx()` resolves `{ user, actor, tenant, membership, role, impersonation }`:
   - `tenant` comes from the URL slug `/t/[slug]`, then `memberships` is checked for `(tenant, user, status='active')`. No membership → 404, never 403 (so the tenant's existence isn't revealed).
   - `sessions.active_tenant_id` only remembers the last-used tenant. It is **never** trusted for authorisation.
3. **Tenant-scoped repo.** All reads and writes go through `tenantDb(ctx)`, which adds `eq(table.tenantId, ctx.tenant.id)` to every query and sets `tenant_id` on every insert. Importing `db` directly outside `src/db/repo` and `src/server/ledger` is blocked by ESLint (`no-restricted-imports`).
4. **Foreign keys don't prove tenancy.** When a request references an ID (fundId, headId, donorId…), load it **through** `tenantDb` before using it. Triggers back this up for ledger lines (I2).
5. **Files.** R2 keys are prefixed with `${tenantId}/`. Presigned URLs are issued only after a tenant check, and expire in 5 min (PUT) or 1 h (GET). Public receipt pages use the random `share_token`, never IDs.
6. **Super Admin** reads across tenants only through `src/server/admin/*`. Every cross-tenant read of financial detail is audited.
7. **Tests.** Every repo function has a test that tenant B cannot read or write tenant A's rows.

## 5. RBAC

| Capability | Super Admin | Inst Admin | Cashier | Collector | Donor |
|---|:-:|:-:|:-:|:-:|:-:|
| Platform dashboard, all tenants, suspend tenant | ✅ | | | | |
| Read/answer feedback & feature requests | ✅ | submit/vote | submit/vote | | |
| Impersonate (audited) | ✅ | | | | |
| Funds / heads / sub-types / payment methods CRUD | | ✅ | | | |
| Users & roles, collector head scopes | | ✅ | | | |
| Inter-fund transfer (create/approve) | | ✅ | | | |
| Period lock/unlock, overdraft toggle, opening balance | | ✅ | | | |
| Record income | | ✅ | ✅ | ✅ assigned heads only, today only | |
| Record expense | | ✅ | ✅ | | |
| Goods receive | | ✅ | ✅ | ✅ (assigned heads) | |
| Goods sell/distribute/write-off | | ✅ | ✅ (write-off: admin only) | | |
| Donors & pledges manage, reset donor PIN | | ✅ | ✅ | view/quick-add donor | |
| Reverse entry | | ✅ any | own entries, same day | | |
| Reports & export | | ✅ all | ✅ all | own collections | own history |
| Print/share receipts | | ✅ | ✅ | ✅ own | download own |

Implemented as `requireRole(ctx, 'cashier')` plus capability helpers (`can(ctx, 'entry.reverse', entry)`) in `src/server/auth/rbac.ts`. **Server-side only.** The UI hides buttons, but the server always decides.

## 6. Super Admin impersonation (security spec)
1. Start: Super Admin picks a tenant and a user (not another super admin, must be an active member), then types a reason (≥ 10 chars). An `impersonation_sessions` row is created (mode `read`, `expires_at` ≤ 30 min), and audit `impersonation.start` is written.
2. A new session cookie is issued with `user_id = target`, `impersonation_session_id = X`. The super admin's own session stays intact and is restored on exit.
3. **Read mode**: every mutating Server Action calls `assertWritable(ctx)` and is rejected. Exports are allowed but audited.
4. **Elevate to write**: a second reason (≥ 10 chars) plus password re-entry → `mode='write'`, `elevated_at`. Every posted entry stores `actor_user_id = superAdmin`, `created_by = target`, `impersonation_session_id`.
5. A **red banner is always visible** ("আপনি X হিসেবে দেখছেন — Super Admin mode", with an exit button). It cannot be dismissed.
6. Auto-expiry, explicit exit and logout all set `ended_at`, and audit `impersonation.end` is written. The tenant's inst admins see an "Admin access log" in settings.
7. Never available: changing the target's password/PIN, deleting the tenant, or approving a maker-checker transfer the super admin requested.

## 7. Payments architecture
- `payment_methods` per tenant: cash, bank, bkash, nagad, bangla_qr. Each gets its own `asset_bank`/`asset_mobile` ledger account per fund.
- **bKash Tokenized Checkout (merchant API)**: create payment → redirect → callback → **execute** → **query** for confirmation → post entry (idempotency `pi:<intentId>`). Credentials are stored AES-GCM encrypted in `payment_methods.config_encrypted`, with the key in `ENCRYPTION_KEY` env.
- **Bangla QR**: v1 uses a static merchant QR on the donation page and receipts → `payment_intent` stays `pending` → cashier reconciles manually against the bank/MFS statement. Dynamic QR plus bank callback in v2 (needs a bank partner).
- **Bank transfer**: donor submits a reference and slip photo → pending intent → cashier verifies → posted.
- Full state machine and ledger rules: LEDGER_RULES §5.8.

## 8. UI/UX guidelines (mobile-first)
- **Design target: 360×740 CSS px, one-handed use.** Desktop is a progressive enhancement (≥ 1024 px adds a sidebar and multi-column tables).
- **Thumb zone.** Primary actions sit in the bottom 40% of the screen. Use a **bottom nav** (Home · Entry ➕ · Transactions · Reports · More), a sticky bottom action bar for forms, and a FAB for "নতুন এন্ট্রি".
- **Touch targets ≥ 44×44 px**, ≥ 8 px apart. Inputs 48 px tall, font-size ≥ 16 px (stops iOS zoom).
- **3-step entry flow** (`/entry`):
  1. **Fund pills** (horizontal scroll, GF preselected) + **Taka ৳ / পণ্য toggle** + **আয়/ব্যয়** segmented control.
  2. **Head → Sub-type** as large tappable chips (recently used first), **amount** with numeric keypad (`inputMode="decimal"`), optional donor lookup (search by name/mobile/Donor ID, with quick-add bottom sheet). For goods: description + quantity + unit + optional estimated ৳.
  3. **Confirm sheet** → post → **receipt screen** with WhatsApp share, PDF and print buttons, plus "আরেকটি এন্ট্রি" (keeps the fund and head selected).
  - Goal: a repeat donation in **≤ 5 taps and ≤ 10 seconds**.
- **Bangla first.** Default `bn`, Bangla digits in display, English digits accepted on input. Language toggle in the app bar.
- **Plain language.** Never show "debit/credit/journal". Use "আয়, ব্যয়, স্থানান্তর, জমা আছে".
- **Colours.** Income = emerald, expense = rose, transfer = sky, goods = amber, with the brand primary taken from `concept-logo.jpg`. Contrast meets WCAG AA. Status is never shown by colour alone (always an icon + label).
- **Every list/screen has states**: skeleton loading, empty (with a CTA), error (with retry). Optimistic UI is not allowed for ledger posts: wait for the server's confirmation, then show the receipt.
- **Performance budget**: JS < 150 KB gzip on entry/dashboard routes, LCP < 2.5 s on a mid-range Android over 4G. Use RSC by default and client components only for interactive pieces. Load `pdfmake`/`exceljs` with dynamic `import()` only when exporting.
- **PWA**: manifest, maskable icons, an offline fallback page ("ইন্টারনেট সংযোগ নেই"), install prompt after the 3rd visit.

## 9. Receipts
- Number format: `${prefix}-${year}-${000123}` (gapless per tenant per year).
- Contents: institution logo/name/address, receipt no, date (Bangla + English), donor name + Donor ID, fund, head → sub-type, amount in digits **and in Bangla words** ("এক হাজার দুইশত টাকা মাত্র") or goods quantity, collector name, QR code linking to `/receipt/[shareToken]` for verification.
- Share: WhatsApp deep link `https://wa.me/?text=` with the public link. PDF is generated client-side (`pdfmake` + Noto Sans Bengali). Print uses an 80 mm thermal CSS layout via `window.print()`.
- Voided receipts render with a diagonal "বাতিল / VOID" watermark.

## 10. Reports & exports
- Dashboard: balance per fund (liquid + goods), this month's income vs expense, pending transfers, pledge arrears count.
- Reports: **Fund-wise summary**, **Head-wise summary (with sub-types)**, **Daily cash book**, **Collector report**, **Pledge matrix**, **Goods register**, **Transfer register**. Ranges: today, month, year, custom.
- Excel: `exceljs` (server action streams the file). PDF: `pdfmake` in the browser with an embedded Bangla font (Workers/Vercel functions have no headless Chrome, and this avoids large bundles server-side).

## 11. Onboarding & feedback
- Signup → create user → create tenant → membership `inst_admin` → **seed** (one transaction): funds GF/MF/FF (MF restricted by default; admin can change it), cash payment method, default heads and sub-types, system heads `GOODS_GAIN/GOODS_LOSS/GOODS_DIST/GATEWAY_FEE`.
- Default income heads: চাঁদা/দান (sub-types: সাদাকাহ, মান্নত, যাকাত, ফিতরা, এককালীন), অফিস আয় (ভর্তি ফি, রেজিস্ট্রেশন ফি, পরীক্ষা ফি, বই/পণ্য বিক্রয়, হোস্টেল ফি). Default expense heads: বেতন, খাবার, বিদ্যুৎ/গ্যাস/পানি, নির্মাণ ও মেরামত, অফিস খরচ, মিসকিন সহায়তা.
- Feedback portal (`feedback` + `feedback_votes`): review (1–5 stars), feature request, bug. Super Admin triages the status and replies, and the institution sees the reply.

## 12. Environment variables
```
TURSO_DATABASE_URL, TURSO_AUTH_TOKEN
BETTER_AUTH_SECRET, BETTER_AUTH_URL
R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL
ENCRYPTION_KEY            # 32-byte base64, for payment_methods.config_encrypted
CRON_SECRET               # protects /api/cron/*
```

## 13. Auth notes
- Better Auth needs `email`. Users signing up with mobile only get a synthetic `+8801XXXXXXXXX@phone.arqamiq.app` (never emailed, hidden in the UI), and log in with mobile + password.
- Donor PIN: hashed with scrypt. 5 failed attempts → `pin_locked_until = now + 15 min`. Rate-limit by IP as well. Reset only by cashier/admin (audited), who reads the new PIN to the donor.
- Session cookies: `HttpOnly; Secure; SameSite=Lax`. Server Actions get Next.js origin checks. Mutations re-check the role on every call.

## 14. Roadmap (out of v1 scope, but the schema is ready for it)
Offline entry (IndexedDB outbox + idempotency keys) · SMS notifications · dynamic Bangla QR · multi-currency · budget vs actual · Hijri calendar display for Zakat/Fitra periods · Capacitor build with Bluetooth thermal printing.
