# LEDGER_RULES.md — ArqamiQ Accounting Constitution

> **Read this before you touch any money code.** Schema: [`src/db/schema.ts`](../src/db/schema.ts). Database guards: [`src/db/triggers.sql`](../src/db/triggers.sql). Proof they work: `npm run test:ledger`.
> If a rule here conflicts with a feature request, **the rule wins**. Ask the human first.

## 1. Mental model

ArqamiQ uses **fund accounting with real double entry**:

- A **Fund (তহবিল)** is a separate bucket of money: GF, MF, FF, or a custom fund.
- Every fund has its own **ledger accounts**: cash, bank/mobile per payment method, inventory, income per head, expense per head, and inter-fund clearing.
- Every money event is one **journal entry** with ≥ 2 **lines**. Σ debit = Σ credit, always.
- Balances are **derived**. `ledger_accounts.balance` is a cache kept up to date *only by a trigger* when an entry is posted.

```
Normal balances (stored as debit-positive: balance = Σdebit − Σcredit)
  asset_cash / asset_bank / asset_mobile / asset_inventory  → positive
  asset_receivable                                          → positive (loan given)
  expense                                                   → positive
  income / equity_opening / liability_loan                  → negative (credit; loan borrowed)
  equity_interfund                                          → ± per fund, Σ across tenant = 0
Trial balance: Σ balance of all accounts in a tenant = 0  (always)
```

Users never see debits and credits. The UI says **আয় / ব্যয় / স্থানান্তর / ব্যালেন্স**. Double entry is plumbing only.

## 2. Units & types

| Thing | Storage | Never |
|---|---|---|
| Money | `INTEGER` **poisha** (৳1 = 100) | `REAL`, JS float arithmetic, `toFixed` for maths |
| Goods quantity | `INTEGER` milli-units (2.5 মণ = 2500) | floats |
| Business date | `TEXT 'YYYY-MM-DD'` in **Asia/Dhaka** | UTC date of `new Date()` (after 6pm UTC it is already the next day in BD) |
| Fiscal year | **Calendar year Jan–Dec**: `fiscal_year = year(entry_date)` (CHECK) | — |
| IDs | ULID text | autoincrement integers exposed to clients |

Helpers live in `src/lib/money.ts`: `toPoisha('1,250.50') → 125050` and `formatTaka(125050, 'bn') → '৳১,২৫০.৫০'`. Parse amounts with these helpers only.

## 3. Invariants (enforced in the DB; IDs are used in code comments and tests)

| ID | Invariant | Enforced by |
|---|---|---|
| **I1** | Every posted entry is balanced (Σdr = Σcr), has ≥ 2 lines, and `amount` = Σdr. The one exception: an *unvalued* goods memo receipt has 0 lines and amount 0 | `je_before_post` |
| **I2** | All lines belong to the entry's tenant. A line's `fund_id`/`head_id` must equal its account's | `jl_before_insert` |
| **I3** | Entries are inserted as `draft`. The only allowed change is draft → posted (with `posted_at`) | `je_insert_draft_only`, `je_before_post` |
| **I4** | Posted entries and all lines are **immutable**: no UPDATE, no DELETE | `je_posted_immutable`, `je_posted_no_delete`, `jl_no_update`, `jl_no_delete` |
| **I5** | Account balances change only when an entry is posted | `je_after_post` |
| **I6** | Liquid accounts (cash/bank/mobile) never go below 0 unless `funds.allow_overdraft = 1`. Inventory and `asset_receivable` never go below 0 (`LEDGER:NEGATIVE_INVENTORY`, `LEDGER:LOAN_OVERCOLLECTED`). `liability_loan` never goes above 0 (`LEDGER:LOAN_OVERREPAID`) | `la_balance_guard`, `la_liability_guard` |
| **I7** | Ledger accounts are never deleted and their identity never changes | `la_identity_immutable`, `la_no_delete` |
| **I8** | Each line is one-sided: `(debit>0) XOR (credit>0)`, both ≥ 0 | CHECK `jl_one_side_ck` |
| **I9** | No posting into a month listed in `period_locks` | `je_before_post` |
| **I10** | A correction is a `reversal` entry pointing to a posted, non-reversal entry of the same tenant with the same amount. Each entry can be reversed **at most once** | `je_before_post` + unique `je_reverses_uq` |
| **I11** | Receipt numbers are gapless per tenant, permanent, and never deleted. Receipts are *voided*, not removed | unique indexes, `rc_*` triggers |
| **I12** | Pledge allocations are append-only. `pledge_periods.paid_amount` = Σ allocations, with 0 ≤ paid ≤ due | `pa_*` triggers + CHECK |
| **I13** | A transfer *out of* a restricted fund needs a Tamleek/Hilla note (≥ 10 chars) and an approval whose mode matches the tenant's active `inst_admin` count: ≥ 2 admins → `maker_checker` (approver ≠ requester); exactly 1 → `solo_admin` (self-confirmation allowed, count snapshot stored); unrestricted source → `direct`. The approver must be an active `inst_admin`. A transfer is created only as `pending_approval` (no approval field pre-filled); its tenant, funds, accounts, amount and requester never change; the posted entry must be this transfer (type `transfer`, amount = 2 × transfer, debits the destination account and credits the source account) and settles at most one transfer. While such a transfer is pending, no active inst_admin of the tenant can be demoted, disabled, re-assigned or removed (cancel or reject the request first). Posted, rejected and cancelled transfers are final | `ift_tamleek_required`, `ift_insert_pending_only`, `ift_tenant_consistency`, `ift_fields_immutable`, `mem_admin_change_blocked`, `mem_admin_delete_blocked`, `ift_approval_rules`, `ift_final_immutable`, unique `ift_entry_uq`, CHECKs `ift_posted_ck`, `ift_tamleek_len_ck`, `ift_reason_ck` |
| **I14** | Audit log is append-only | `audit_no_update/delete` |
| **I15** | Every entry has a unique `(tenant_id, idempotency_key)`. Retries return the existing entry | unique `je_idem_uq` |
| **I16** | Every entry records `created_by` (effective user) **and** `actor_user_id` (real human). They differ only while impersonating | NOT NULL + app |

The app must also check these before writing, for friendly error messages. The DB is the last line of defence and **must never be weakened** to make a feature work.

## 4. The posting procedure (the only way money moves)

All posting goes through `src/server/ledger/post.ts` → `postEntry(ctx, spec)`. Nothing else may insert into `journal_entries` or `journal_lines`.

```
db.transaction('write'):
  1. If idempotency_key exists → return the existing entry (no-op).
  2. Authorise: role + head scope (collector) + impersonation mode (read ⇒ reject).
  3. Resolve/auto-create ledger accounts:
       key = `${fundId}:${type}:${headId ?? paymentMethodId ?? partyId ?? '-'}`
  4. INSERT journal_entries (status='draft').
  5. INSERT journal_lines.
  6. UPDATE journal_entries SET status='posted', posted_at=now   ← triggers check I1, I5, I6, I9, I10
  7. Side tables: receipt (step 8), pledge_allocations, inventory rows, payment_intent link.
  8. Receipt number:
       INSERT INTO receipt_sequences(tenant_id, year, last_no) VALUES (?, 0, COALESCE(MAX(seq), 0) + 1)
       ON CONFLICT DO UPDATE SET last_no = last_no + 1 RETURNING last_no
       receipt_no = `${tenant.receipt_prefix}-${pad6(last_no)}`
  9. INSERT audit_logs (action='entry.post', after=spec, actor/effective/impersonation ids).
commit  → any LEDGER:* error rolls back everything, including the receipt number (stays gapless).
```

Map the `LEDGER:<CODE>` / `SECURITY:<CODE>` messages to i18n keys under `errors.ledger.<CODE>`.

## 5. Entry recipes

Notation: `Dr account (fund)` / `Cr account (fund)`.

### 5.1 Cash income (donation, fee)
```
Dr asset_cash|bank|mobile (F)       amount
Cr income:<head> (F)                amount
```
`subtype_id`, `donor_id` and `payer_name` go on the entry header. Issue a receipt.

### 5.2 Expense
```
Dr expense:<head> (F)               amount
Cr asset_cash|bank|mobile (F)       amount     ← I6 blocks overspend
```
Expenses must carry a voucher photo (`attachments`) when amount ≥ `tenant.settings.voucherRequiredAbove` (default ৳1,000). This is checked in the app.

### 5.3 Inter-fund transfer (e.g. Miskin → General)
One `interfund_transfers` row (reason ≥ 5 chars, required) plus **one** `transfer` entry with 4 lines:
```
Dr asset_cash (TO)                  amount
Dr equity_interfund (FROM)          amount
Cr asset_cash (FROM)                amount     ← I6 checks source
Cr equity_interfund (TO)            amount
```
- `entry.amount` = 2 × transfer amount (Σdr). Reports show the transfer amount.
- **Not restricted source:** the Institution Admin creates and approves in one step (`approval_mode = 'direct'`).
- **Restricted source (`is_restricted`, e.g. Zakat/Miskin):** a **Tamleek/Hilla note** (`tamleek_note`, ≥ 10 chars: how ownership passed to an eligible poor person) is mandatory at request time, with an optional proof attachment of the same tenant. Status `pending_approval`; the entry is posted at approval time. The UI shows a shariah warning. The app computes the mode and the trigger verifies it against the live admin count (`admin_count_at_approval` must be truthful):
  - **≥ 2 active inst_admins → `maker_checker`:** a *different* inst_admin approves.
  - **exactly 1 active inst_admin → `solo_admin`:** that admin may confirm their own request. The snapshot is the evidence.
- **Admin changes are frozen while a restricted transfer is pending** (`LEDGER:ADMIN_CHANGE_BLOCKED`), so one admin cannot demote the other to become `solo_admin`. The UI must offer "cancel request" next to that error. Residual risk: demote first, then request, then approve alone in separate steps. Role changes are audited (P5-S02) and the other admin should be notified.
- Text minimums (tamleek note ≥ 10, reason ≥ 5) count characters after stripping spaces, tabs, LF and CR, so whitespace cannot pass as text.
- Request and approval are two steps: INSERT as `pending_approval`, then (same write transaction for `direct`) post the entry, then UPDATE `status='posted'`. A request cannot be edited; cancel and re-request.
- Σ equity_interfund across the tenant is always 0. The nightly job alerts if it isn't.

### 5.4 In-kind goods (পণ্য দান)

| Step | Valued (estimated_value > 0) | Unvalued (land, unknown) |
|---|---|---|
| Receive | `goods_receipt`: Dr asset_inventory (F) / Cr income:<head> (F) at estimated value. `inventory_items.book_value = estimated_value` | `goods_receipt` with **0 lines, amount 0** (memo). Item has book_value 0. A receipt is still issued (shows quantity, no ৳) |
| Store | `inventory_movements(type='store')`. No ledger effect | same |
| Sell (qty q, proceeds P) | book value out `B = round(book_value × q / remaining)`. `goods_sale`: Dr cash P; Cr asset_inventory B; and the difference: P > B → Cr income:GOODS_GAIN (P−B); P < B → Dr expense:GOODS_LOSS (B−P) | `goods_sale`: Dr cash P / Cr income:GOODS_GAIN P (all proceeds are income at sale) |
| Distribute to beneficiaries | `goods_distribution`: Dr expense:GOODS_DIST B / Cr asset_inventory B | movement only, no ledger lines (no entry) |
| Spoiled/lost | `goods_writeoff`: Dr expense:GOODS_LOSS B / Cr asset_inventory B. Needs inst_admin + reason | movement only |

- Partial disposal: decrement `remaining_milli` and `book_value`. Status becomes `partially_disposed`, and `sold`/`distributed`/`written_off` when remaining = 0. On the **last** disposal, B = the whole remaining book_value, so rounding never leaves dust.
- Goods stay in the fund that received them. If a sale should benefit another fund, record the sale in the original fund and then do a transfer.
- `GOODS_GAIN`, `GOODS_LOSS`, `GOODS_DIST` are system heads seeded per tenant (`is_system = 1`).
- No revaluation in v1. If the estimate was wrong, reverse and re-enter.

### 5.5 Pledges (প্রতিশ্রুতি). These are commitments, not ledger events
- Pledges create **no journal lines**. Money hits the ledger only when it is actually paid (cash basis), so donors never show up as debtors in the fund balance.
- `pledge_periods` rows are generated lazily, up to the current period (and on the pledge page). `due_amount` is a **snapshot** of `pledges.amount` at generation time, so later changes don't rewrite history.
- **Payment allocation:** each payment is a normal income entry (5.1) with `fund/head` = the pledge's own. Then:
  1. If the cashier picked periods → allocate to those.
  2. Otherwise **FIFO**: oldest `unpaid`/`partial` period first, filling each up to `due_amount`.
  3. **Overpayment / advance**: create future periods as needed (up to `end_period`) and fill them.
  4. Anything left beyond `end_period` stays an unallocated donation on the same entry. The receipt shows "অতিরিক্ত দান".
- **Partial payment**: the period becomes `partial` (trigger). The matrix shows paid/due.
- **Amount change**: update `pledges.amount` (audited). It applies to periods generated from then on.
- **Pause/cancel**: future periods are marked `waived` (no allocation allowed). Already-paid periods are untouched. Waived periods never count as arrears.
- **Reversing a pledge payment**: post the reversal, then insert **negative** allocations that mirror the original ones (trigger recomputes status).
- A payment must not be split across different funds. One pledge = one fund + head.

Matrix query (monthly, year Y): `pledge_periods WHERE pledge_id IN (...) AND period LIKE 'Y-%'` → 12 cells per donor: ✓ paid, ◐ partial, ✗ unpaid, — waived/not yet.

### 5.6 Corrections (reversal)
- Receipts and entries are **never edited or deleted**. To correct: post a `reversal` with mirrored lines and a reason, then set `receipts.voided_by_entry_id`, then (optionally) post the correct entry with a new receipt number.
- A reversal of income can trip **I6** if the money has already been spent. Show the message "এই টাকা ইতিমধ্যে খরচ হয়েছে". The admin must either temporarily enable overdraft (audited) or reverse the later expense first.
- Cashiers may reverse their **own** entries made the same day. Anything older needs inst_admin.

### 5.7 Opening balances (moving over from paper books)
One `opening_balance` entry per fund: Dr asset_cash / Cr equity_opening. Only allowed when the fund has no other posted entries, and only by inst_admin.

### 5.8 Online payments (bKash / Bangla QR / bank)
- `payment_intents` state machine: `created → pending → paid → reconciled` (or `failed/cancelled/expired`).
- **Webhook / callback**: verify the signature, then run *execute/query* against the provider API. Never trust the redirect alone.
- `UNIQUE(provider, provider_txn_id)` plus a link from the intent to `entry_id`: an entry is posted **exactly once** (`idempotency_key = 'pi:' + intent.id`). Duplicate or out-of-order webhooks become no-ops.
- Ledger: Dr asset_mobile (payment method's account, F) / Cr income:<head> (F).
- Manual reconciliation (bank transfer / static QR): the cashier matches a bank SMS/statement line to an intent, or creates the income directly. `reconciled_by` is recorded.
- Provider fees (bKash MDR): post as a separate expense entry, head `GATEWAY_FEE`, at settlement time. Income stays gross.

### 5.9 Loans (ঋণ গ্রহণ ও প্রদান)
Parties (`parties`: `person | bank | org`) have per-fund ledger accounts (`liability_loan` for borrowing, `asset_receivable` for lending). Loan operations are cash/bank/mobile movements and never affect income or expense:
- **Borrow (`loan_receive`):** `Dr asset_cash|bank|mobile (F)` / `Cr liability_loan:<party> (F)`. Creates a `loans` row (`direction='borrow'`, `open_entry_id`).
- **Repay (`loan_repay`):** `Dr liability_loan:<party> (F)` / `Cr asset_cash|bank|mobile (F)`. `la_liability_guard` blocks repaying more than owed (`LEDGER:LOAN_OVERREPAID`); `la_balance_guard` blocks overspending the liquid account.
- **Lend (`loan_give`):** `Dr asset_receivable:<party> (F)` / `Cr asset_cash|bank|mobile (F)`. `la_balance_guard` blocks overspending the liquid account. Creates a `loans` row (`direction='lend'`, `open_entry_id`).
- **Collect (`loan_collect`):** `Dr asset_cash|bank|mobile (F)` / `Cr asset_receivable:<party> (F)`. `la_balance_guard` blocks collecting more than lent (`LEDGER:LOAN_OVERCOLLECTED`).
- `loans.repaid_amount` tracks settled principal (`0 <= repaid_amount <= principal`); `status` moves `open → settled` when `repaid_amount = principal`.

### 5.10 Intra-fund cash/bank move (একই তহবিলে নগদ ↔ ব্যাংক স্থানান্তর)
Moving money between cash box, bank, and mobile wallets **within the same fund** (`cash_move`):
```
Dr asset_cash|bank|mobile (F)       amount
Cr asset_cash|bank|mobile (F)       amount
```
- `je_before_post` enforces `LEDGER:CASH_MOVE_INVALID` if lines span more than one `fund_id`, mismatch a non-null header `fund_id`, or touch any non-liquid account (`type NOT IN ('asset_cash','asset_bank','asset_mobile')`).
- Excluded from income/expense totals; leaves fund total `liquid` unchanged.

## 6. Negative balances & concurrency
- `la_balance_guard` runs inside the posting transaction. Turso/libSQL serialises write transactions, so two cashiers spending the last ৳500 at the same moment cannot both succeed. The second gets `LEDGER:NEGATIVE_BALANCE`.
- The check is **per liquid account**, not per fund total. Cash box money cannot pay a bank cheque.
- To enable overdraft on a fund: inst_admin only, with an audit row (`fund.overdraft.enable`). The UI shows a red badge on the fund while it is negative.

## 7. Period locks
- inst_admin locks a month after reconciling (`period_locks`). Unlocking deletes the row and must write `period.unlock` to the audit log with a reason.
- Back-dating within an open month is allowed for inst_admin/cashier up to `settings.backdateDays` (default 7). Collectors always post with today's date.

## 8. Reports (read-only, derived)
- **Fund balance** = `v_fund_balances` (`liquid`, `inventory`, `payable`, `receivable`; net = `liquid + inventory - payable + receivable`).
- **Head-wise income/expense** for a range = Σ lines on income/expense accounts, joined to posted entries in range, grouped by fund, head and subtype. Income shown as Σcredit − Σdebit.
- Reversals stay in the books and net out. Reports have a toggle "hide reversed pairs" (default on).
- In-kind goods appear in a separate "পণ্য" section with quantities. Valued goods are also included in ৳ totals.
- Transfers appear as "স্থানান্তর (আগত/বহির্গামী)" per fund and are **excluded** from income/expense totals.
- **Nightly integrity job**: (a) cached balance = Σ posted lines for every account; (b) tenant trial balance = 0; (c) Σ interfund = 0; (d) receipt sequences have no gaps. Any failure → alert the Super Admin.
- **Paper receipt books (CR13)**: the register shows cash income from posted, non-reversed entries tied to each assignment. Goods and voided entries retain their page but contribute no cash. A verified return freezes the assignment amount in poisha and advances the next range to the page after the declared last page. At posting time, `je_before_post` requires any book-backed entry (`receipt_book_id` / `receipt_book_assignment_id`) to be `income` or `goods_receipt` on an active assignment of the `created_by` member in the same tenant, with canonical digit `slip_number` within `[page_from, page_to]`; partial unique index `je_receipt_book_page_uq` prevents page reuse (including after reversal). The nightly integrity check reports changes after return and discrepancies between book totals and summed returns without modifying either amount.
- **Late page links**: append-only `receipt_book_links` attach eligible posted income, expense or goods receipts to an active assignment. An admin or cashier can use any active assignment in the tenant. Other staff must own both the entry and assignment. A page is unique across original and late links. Expenses remain expenses and linked cash income counts toward return verification. Posted entries and lines stay immutable.

## 9. Edge-case decisions log

| Case | Decision |
|---|---|
| Spend more than the balance | Blocked (I6). Per-fund overdraft opt-in, audited |
| Two cashiers race on the last taka | Serialised write tx → second fails cleanly |
| Edit a wrong receipt | Reverse, void, re-issue. Old receipt prints "বাতিল / VOID" |
| Reverse income already spent | Blocked by I6 unless admin resolves (5.6) |
| Partial pledge payment | Period = partial. FIFO by default |
| Pledge overpayment | Fill future periods, then extra donation |
| Pledge amount changed | Snapshot `due_amount`. Only future periods change |
| Goods sold above/below estimate | Gain/loss heads |
| Goods with no value (land) | Memo only. Proceeds = income at sale |
| Rounding on partial goods sale | Pro-rata. Last disposal takes the remainder |
| Duplicate submit / double-tap / webhook replay | Idempotency key / unique provider txn |
| Post into a closed month | Blocked (I9) |
| Impersonating admin tries to post | Rejected unless the session was elevated to write mode (reason ≥ 10 chars). Everything audited with both user IDs |
| Restricted fund drained by one admin | Tamleek note required; maker-checker when ≥ 2 admins, audited solo-admin confirmation when exactly 1 (I13) |
| Tenant suspended | Posting blocked. Reads allowed |
| Head deactivated | Hidden from entry form. History intact (no deletes) |
| Fund deleted | Not possible once it has accounts. Use `is_active = 0` |

## 10. Database access rules (found by review, 2026-11-24)
- **Write transactions** start with `beginWrite(client)` (`src/db/pragmas.ts`): it sets `foreign_keys` and `recursive_triggers` inside the transaction. With `recursive_triggers` off, `INSERT OR REPLACE` deletes the row it replaces without firing any BEFORE DELETE trigger, so it can overwrite audit rows, posted entries, ledger accounts and receipts. Application code must also never write `OR REPLACE` / `REPLACE INTO` (lint rule). Unverified: behaviour of the pragma on a real Turso remote connection (check in P13-S02).
- **Interfund transfers are never deleted** (`ift_no_delete`): cancel or reject by status. Their `id` never changes.
- **A fund's `is_restricted` flag is editable only while the fund has zero ledger entries** (decision D13, 2026-11-24). Once any journal line (draft, posted or reversed) touches the fund, changing the flag fails with `LEDGER:FUND_CHANGE_BLOCKED` (`fund_restriction_frozen`). This keeps Zakat/Miskin money under the Tamleek and maker-checker rules for good. Re-saving the same value is fine. The UI must disable the toggle and say why. A mistake on a used fund is fixed by creating a new fund and transferring (with Tamleek), never by flipping the flag.
- **"Is this text empty?" checks** strip space, tab, LF, CR, NBSP, zero-width and other Unicode spaces (`src/db/ws.ts`, mirrored in `triggers.sql`). The app's zod schemas must apply the same rule so users get a friendly message.
