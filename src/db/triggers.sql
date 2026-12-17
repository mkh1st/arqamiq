-- ArqamiQ ledger invariants — enforced by the database itself.
-- Spec: .ai/LEDGER_RULES.md (invariant IDs I1..I14 referenced below).
-- Idempotent: re-applied by src/db/migrate.ts after every Drizzle migration.
-- All errors are RAISE(ABORT, 'LEDGER:<CODE>') so the app can map them to i18n messages.

-- ───────────── journal_entries ─────────────

-- I3: entries are born as drafts (posting is a separate, checked transition).
DROP TRIGGER IF EXISTS je_insert_draft_only;
CREATE TRIGGER je_insert_draft_only BEFORE INSERT ON journal_entries
WHEN NEW.status <> 'draft'
BEGIN SELECT RAISE(ABORT, 'LEDGER:INSERT_MUST_BE_DRAFT'); END;

-- I4: posted entries are immutable.
DROP TRIGGER IF EXISTS je_posted_immutable;
CREATE TRIGGER je_posted_immutable BEFORE UPDATE ON journal_entries
WHEN OLD.status = 'posted'
BEGIN SELECT RAISE(ABORT, 'LEDGER:POSTED_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS je_posted_no_delete;
CREATE TRIGGER je_posted_no_delete BEFORE DELETE ON journal_entries
WHEN OLD.status = 'posted'
BEGIN SELECT RAISE(ABORT, 'LEDGER:POSTED_IMMUTABLE'); END;

-- I1, I2, I8, I9, I10: checks at the moment of posting.
DROP TRIGGER IF EXISTS je_before_post;
CREATE TRIGGER je_before_post BEFORE UPDATE OF status ON journal_entries
WHEN OLD.status = 'draft' AND NEW.status = 'posted'
BEGIN
  -- only the status/posted_at may change during posting
  SELECT RAISE(ABORT, 'LEDGER:POST_CHANGES_FIELDS')
  WHERE NEW.amount <> OLD.amount OR NEW.tenant_id <> OLD.tenant_id OR NEW.entry_date <> OLD.entry_date
     OR NEW.type <> OLD.type OR NEW.slip_number IS NOT OLD.slip_number
     OR NEW.receipt_book_id IS NOT OLD.receipt_book_id
     OR NEW.receipt_book_assignment_id IS NOT OLD.receipt_book_assignment_id OR NEW.posted_at IS NULL;

  -- I2, I16: optional paper book provenance shares the entry's tenant and effective user.
  SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID')
  WHERE (NEW.receipt_book_id IS NOT NULL OR NEW.receipt_book_assignment_id IS NOT NULL)
    AND NOT EXISTS (
      SELECT 1 FROM receipt_book_assignments a
      JOIN receipt_books b ON b.id = a.book_id AND b.tenant_id = a.tenant_id
      JOIN memberships m ON m.id = a.membership_id AND m.tenant_id = a.tenant_id
      WHERE a.id = NEW.receipt_book_assignment_id AND b.id = NEW.receipt_book_id
        AND a.tenant_id = NEW.tenant_id AND m.user_id = NEW.created_by
        AND NEW.type IN ('income', 'goods_receipt')
        AND a.status = 'active' AND b.status = 'assigned' AND m.status = 'active'
        AND NEW.reverses_entry_id IS NULL
        AND CAST(CAST(NEW.slip_number AS INTEGER) AS TEXT) = NEW.slip_number
        AND CAST(NEW.slip_number AS INTEGER) BETWEEN a.page_from AND a.page_to
    );

  SELECT RAISE(ABORT, 'LEDGER:RECEIPT_PAGE_ALREADY_USED')
  WHERE EXISTS (SELECT 1 FROM receipt_book_links l WHERE l.tenant_id = NEW.tenant_id
    AND l.book_id = NEW.receipt_book_id AND l.page = CAST(NEW.slip_number AS INTEGER));

  -- I1: Σdebit = Σcredit, ≥ 2 lines (except an unvalued goods memo receipt: 0 lines, amount 0)
  SELECT RAISE(ABORT, 'LEDGER:UNBALANCED')
  WHERE (SELECT COALESCE(SUM(debit),0) - COALESCE(SUM(credit),0) FROM journal_lines WHERE entry_id = NEW.id) <> 0;

  SELECT RAISE(ABORT, 'LEDGER:TOO_FEW_LINES')
  WHERE (SELECT COUNT(*) FROM journal_lines WHERE entry_id = NEW.id) < 2
    AND NOT (NEW.type = 'goods_receipt' AND NEW.amount = 0
             AND (SELECT COUNT(*) FROM journal_lines WHERE entry_id = NEW.id) = 0);

  -- header amount must equal total debits
  SELECT RAISE(ABORT, 'LEDGER:AMOUNT_MISMATCH')
  WHERE NEW.amount <> (SELECT COALESCE(SUM(debit),0) FROM journal_lines WHERE entry_id = NEW.id);

  -- I9: closed month
  SELECT RAISE(ABORT, 'LEDGER:PERIOD_LOCKED')
  WHERE EXISTS (SELECT 1 FROM period_locks
                WHERE tenant_id = NEW.tenant_id AND period = substr(NEW.entry_date, 1, 7));

  -- I10: reversals target a posted, same-tenant, non-reversal entry and mirror its amount
  SELECT RAISE(ABORT, 'LEDGER:BAD_REVERSAL')
  WHERE NEW.type = 'reversal' AND NOT EXISTS (
    SELECT 1 FROM journal_entries o
    WHERE o.id = NEW.reverses_entry_id AND o.tenant_id = NEW.tenant_id
      AND o.status = 'posted' AND o.type <> 'reversal' AND o.amount = NEW.amount);

  -- tenant must be active
  SELECT RAISE(ABORT, 'LEDGER:TENANT_SUSPENDED')
  WHERE (SELECT status FROM tenants WHERE id = NEW.tenant_id) <> 'active';

  -- cash_move: intra-fund liquid-to-liquid only
  SELECT RAISE(ABORT, 'LEDGER:CASH_MOVE_INVALID')
  WHERE NEW.type = 'cash_move' AND (
    (SELECT COUNT(DISTINCT fund_id) FROM journal_lines WHERE entry_id = NEW.id) <> 1
    OR (NEW.fund_id IS NOT NULL AND EXISTS (SELECT 1 FROM journal_lines WHERE entry_id = NEW.id AND fund_id <> NEW.fund_id))
    OR EXISTS (SELECT 1 FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
               WHERE l.entry_id = NEW.id AND a.type NOT IN ('asset_cash','asset_bank','asset_mobile'))
  );
END;

-- I5: account balances move only when an entry is posted.
DROP TRIGGER IF EXISTS je_after_post;
CREATE TRIGGER je_after_post AFTER UPDATE OF status ON journal_entries
WHEN OLD.status = 'draft' AND NEW.status = 'posted'
BEGIN
  -- unary `+l.account_id` prevents scanning `jl_account_idx` across the account's full history and forces `jl_entry_line_uq (entry_id=?)`
  UPDATE ledger_accounts
  SET balance = balance + (SELECT SUM(l.debit) - SUM(l.credit) FROM journal_lines l
                           WHERE l.entry_id = NEW.id AND +l.account_id = ledger_accounts.id)
  WHERE id IN (SELECT account_id FROM journal_lines WHERE entry_id = NEW.id);
END;

-- ───────────── journal_lines ─────────────

-- I2, I3: lines attach only to draft entries of the same tenant; denormalised fund/head must match account.
DROP TRIGGER IF EXISTS jl_before_insert;
CREATE TRIGGER jl_before_insert BEFORE INSERT ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:ENTRY_NOT_DRAFT')
  WHERE NOT EXISTS (SELECT 1 FROM journal_entries
                    WHERE id = NEW.entry_id AND status = 'draft' AND tenant_id = NEW.tenant_id);

  SELECT RAISE(ABORT, 'LEDGER:ACCOUNT_MISMATCH')
  WHERE NOT EXISTS (SELECT 1 FROM ledger_accounts a
                    WHERE a.id = NEW.account_id AND a.tenant_id = NEW.tenant_id
                      AND a.fund_id = NEW.fund_id AND a.head_id IS NEW.head_id);
END;

-- I4: lines are never edited or deleted (failed drafts disappear via transaction rollback).
DROP TRIGGER IF EXISTS jl_no_update;
CREATE TRIGGER jl_no_update BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'LEDGER:LINES_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS jl_no_delete;
CREATE TRIGGER jl_no_delete BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'LEDGER:LINES_IMMUTABLE'); END;

-- ───────────── ledger_accounts ─────────────

-- I6: liquid balances never negative unless fund.allow_overdraft; inventory & loan receivables never negative; loan liabilities never positive.
DROP TRIGGER IF EXISTS la_balance_guard;
CREATE TRIGGER la_balance_guard BEFORE UPDATE OF balance ON ledger_accounts
WHEN NEW.balance < 0 AND NEW.balance < OLD.balance
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:NEGATIVE_BALANCE')
  WHERE NEW.type IN ('asset_cash','asset_bank','asset_mobile')
    AND (SELECT allow_overdraft FROM funds WHERE id = NEW.fund_id) = 0;

  SELECT RAISE(ABORT, 'LEDGER:NEGATIVE_INVENTORY')
  WHERE NEW.type = 'asset_inventory';

  SELECT RAISE(ABORT, 'LEDGER:LOAN_OVERCOLLECTED')
  WHERE NEW.type = 'asset_receivable';
END;

DROP TRIGGER IF EXISTS la_liability_guard;
CREATE TRIGGER la_liability_guard BEFORE UPDATE OF balance ON ledger_accounts
WHEN NEW.type = 'liability_loan' AND NEW.balance > 0 AND NEW.balance > OLD.balance
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:LOAN_OVERREPAID');
END;

-- I7: account identity is immutable; accounts with history cannot be deleted.
DROP TRIGGER IF EXISTS la_identity_immutable;
CREATE TRIGGER la_identity_immutable BEFORE UPDATE OF tenant_id, fund_id, type, head_id, payment_method_id, party_id, key ON ledger_accounts
BEGIN SELECT RAISE(ABORT, 'LEDGER:ACCOUNT_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS la_no_delete;
CREATE TRIGGER la_no_delete BEFORE DELETE ON ledger_accounts
BEGIN SELECT RAISE(ABORT, 'LEDGER:ACCOUNT_IMMUTABLE'); END;

-- ───────────── receipts ─────────────

-- I11: receipt numbers are permanent; receipts are voided (voided_by_entry_id), never deleted.
DROP TRIGGER IF EXISTS rc_identity_immutable;
CREATE TRIGGER rc_identity_immutable BEFORE UPDATE OF tenant_id, entry_id, year, seq, receipt_no ON receipts
BEGIN SELECT RAISE(ABORT, 'LEDGER:RECEIPT_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS rc_no_delete;
CREATE TRIGGER rc_no_delete BEFORE DELETE ON receipts
BEGIN SELECT RAISE(ABORT, 'LEDGER:RECEIPT_IMMUTABLE'); END;

-- ───────────── pledges ─────────────

-- I12: allocations are append-only and keep pledge_periods.paid_amount/status in sync.
DROP TRIGGER IF EXISTS pa_before_insert;
CREATE TRIGGER pa_before_insert BEFORE INSERT ON pledge_allocations
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:ALLOC_ENTRY_NOT_POSTED')
  WHERE NOT EXISTS (SELECT 1 FROM journal_entries
                    WHERE id = NEW.entry_id AND tenant_id = NEW.tenant_id AND status = 'posted');
  SELECT RAISE(ABORT, 'LEDGER:ALLOC_PERIOD_WAIVED')
  WHERE NEW.amount > 0 AND (SELECT status FROM pledge_periods WHERE id = NEW.pledge_period_id) = 'waived';
END;

DROP TRIGGER IF EXISTS pa_after_insert;
CREATE TRIGGER pa_after_insert AFTER INSERT ON pledge_allocations
BEGIN
  UPDATE pledge_periods
  SET paid_amount = paid_amount + NEW.amount,
      status = CASE
        WHEN status = 'waived' THEN 'waived'
        WHEN paid_amount + NEW.amount = 0 THEN 'unpaid'
        WHEN paid_amount + NEW.amount >= due_amount THEN 'paid'
        ELSE 'partial' END
  WHERE id = NEW.pledge_period_id;
END;

DROP TRIGGER IF EXISTS pa_no_update;
CREATE TRIGGER pa_no_update BEFORE UPDATE ON pledge_allocations
BEGIN SELECT RAISE(ABORT, 'LEDGER:ALLOC_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS pa_no_delete;
CREATE TRIGGER pa_no_delete BEFORE DELETE ON pledge_allocations
BEGIN SELECT RAISE(ABORT, 'LEDGER:ALLOC_IMMUTABLE'); END;

-- ───────────── inter-fund transfers ─────────────

-- I13a: transfers OUT of a restricted fund (Zakat/Miskin) require a Tamleek/Hilla reference note.
--       Checked at request time (insert) and again at posting time (update).
DROP TRIGGER IF EXISTS ift_tamleek_required;
CREATE TRIGGER ift_tamleek_required BEFORE INSERT ON interfund_transfers
WHEN (SELECT is_restricted FROM funds WHERE id = NEW.from_fund_id) = 1
 AND length(trim(coalesce(NEW.tamleek_note, ''), ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) < 10  -- trim() alone strips spaces only
BEGIN SELECT RAISE(ABORT, 'LEDGER:TAMLEEK_REQUIRED'); END;

-- A transfer is only ever CREATED as a pending request. Reaching 'posted' must go through
-- ift_approval_rules (an UPDATE of status), so no approval field may be pre-filled on insert.
DROP TRIGGER IF EXISTS ift_insert_pending_only;
CREATE TRIGGER ift_insert_pending_only BEFORE INSERT ON interfund_transfers
WHEN NEW.status <> 'pending_approval'
  OR NEW.approved_by IS NOT NULL OR NEW.approval_mode IS NOT NULL
  OR NEW.admin_count_at_approval IS NOT NULL OR NEW.entry_id IS NOT NULL OR NEW.decided_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'LEDGER:TRANSFER_STATE'); END;

-- Funds, accounts and attachment must all belong to the transfer's tenant; each account must
-- belong to its stated fund and be a liquid account (cash/bank/mobile).
DROP TRIGGER IF EXISTS ift_tenant_consistency;
CREATE TRIGGER ift_tenant_consistency BEFORE INSERT ON interfund_transfers
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:TRANSFER_TENANT_MISMATCH')
  WHERE (SELECT tenant_id FROM funds WHERE id = NEW.from_fund_id) IS NOT NEW.tenant_id
     OR (SELECT tenant_id FROM funds WHERE id = NEW.to_fund_id) IS NOT NEW.tenant_id
     OR (SELECT tenant_id FROM ledger_accounts WHERE id = NEW.from_account_id) IS NOT NEW.tenant_id
     OR (SELECT tenant_id FROM ledger_accounts WHERE id = NEW.to_account_id) IS NOT NEW.tenant_id
     OR (SELECT fund_id FROM ledger_accounts WHERE id = NEW.from_account_id) IS NOT NEW.from_fund_id
     OR (SELECT fund_id FROM ledger_accounts WHERE id = NEW.to_account_id) IS NOT NEW.to_fund_id
     OR (SELECT type FROM ledger_accounts WHERE id = NEW.from_account_id) NOT IN ('asset_cash','asset_bank','asset_mobile')
     OR (SELECT type FROM ledger_accounts WHERE id = NEW.to_account_id) NOT IN ('asset_cash','asset_bank','asset_mobile')
     OR (NEW.tamleek_attachment_id IS NOT NULL AND
         (SELECT tenant_id FROM attachments WHERE id = NEW.tamleek_attachment_id) IS NOT NEW.tenant_id);
END;

-- What was requested cannot be re-pointed or re-priced: cancel and request again instead.
DROP TRIGGER IF EXISTS ift_fields_immutable;
CREATE TRIGGER ift_fields_immutable BEFORE UPDATE ON interfund_transfers
WHEN NEW.id IS NOT OLD.id OR NEW.tenant_id IS NOT OLD.tenant_id
  OR NEW.from_fund_id IS NOT OLD.from_fund_id OR NEW.to_fund_id IS NOT OLD.to_fund_id
  OR NEW.from_account_id IS NOT OLD.from_account_id OR NEW.to_account_id IS NOT OLD.to_account_id
  OR NEW.amount IS NOT OLD.amount OR NEW.requested_by IS NOT OLD.requested_by
  OR NEW.idempotency_key IS NOT OLD.idempotency_key
BEGIN SELECT RAISE(ABORT, 'LEDGER:TRANSFER_FIELDS_IMMUTABLE'); END;

-- I13b: approval rules at posting.
--   source not restricted → approval_mode 'direct' (any active inst_admin)
--   source restricted, active admins ≥ 2 → 'maker_checker', approver ≠ requester
--   source restricted, active admins = 1 → 'solo_admin', self-confirmation allowed
--   approver must always be an active inst_admin of the tenant; admin count snapshot must be truthful.
DROP TRIGGER IF EXISTS ift_maker_checker;
DROP TRIGGER IF EXISTS ift_approval_rules;
CREATE TRIGGER ift_approval_rules BEFORE UPDATE OF status ON interfund_transfers
WHEN NEW.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:TRANSFER_STATE')
  WHERE OLD.status <> 'pending_approval';

  SELECT RAISE(ABORT, 'LEDGER:APPROVER_NOT_ADMIN')
  WHERE NOT EXISTS (SELECT 1 FROM memberships
                    WHERE tenant_id = NEW.tenant_id AND user_id = NEW.approved_by
                      AND role = 'inst_admin' AND status = 'active');

  SELECT RAISE(ABORT, 'LEDGER:ADMIN_COUNT_MISMATCH')
  WHERE NEW.admin_count_at_approval IS NOT
        (SELECT COUNT(*) FROM memberships
         WHERE tenant_id = NEW.tenant_id AND role = 'inst_admin' AND status = 'active');

  SELECT RAISE(ABORT, 'LEDGER:TAMLEEK_REQUIRED')
  WHERE (SELECT is_restricted FROM funds WHERE id = NEW.from_fund_id) = 1
    AND length(trim(coalesce(NEW.tamleek_note, ''), ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) < 10;

  SELECT RAISE(ABORT, 'LEDGER:APPROVAL_MODE_INVALID')
  WHERE CASE
    WHEN (SELECT is_restricted FROM funds WHERE id = NEW.from_fund_id) = 0
      THEN NEW.approval_mode IS NOT 'direct'
    WHEN NEW.admin_count_at_approval = 1
      THEN NEW.approval_mode IS NOT 'solo_admin'
    ELSE NEW.approval_mode IS NOT 'maker_checker'
  END;

  SELECT RAISE(ABORT, 'LEDGER:MAKER_CHECKER_REQUIRED')
  WHERE NEW.approval_mode = 'maker_checker' AND NEW.approved_by = NEW.requested_by;

  -- The linked entry must be THIS transfer: posted, same tenant, type 'transfer', amount = 2 × transfer,
  -- debiting the destination account and crediting the source account by the transfer amount.
  -- (One entry can settle only one transfer: unique index ift_entry_uq.)
  SELECT RAISE(ABORT, 'LEDGER:TRANSFER_ENTRY_MISMATCH')
  WHERE NOT EXISTS (SELECT 1 FROM journal_entries e
                    WHERE e.id = NEW.entry_id AND e.tenant_id = NEW.tenant_id
                      AND e.type = 'transfer' AND e.status = 'posted' AND e.amount = NEW.amount * 2)
     OR NOT EXISTS (SELECT 1 FROM journal_lines l
                    WHERE l.entry_id = NEW.entry_id AND l.account_id = NEW.to_account_id AND l.debit = NEW.amount)
     OR NOT EXISTS (SELECT 1 FROM journal_lines l
                    WHERE l.entry_id = NEW.entry_id AND l.account_id = NEW.from_account_id AND l.credit = NEW.amount);
END;

-- Transfers are never deleted (cancel or reject by status). With recursive_triggers=ON (src/db/pragmas.ts)
-- this also stops INSERT OR REPLACE from overwriting one.
DROP TRIGGER IF EXISTS ift_no_delete;
CREATE TRIGGER ift_no_delete BEFORE DELETE ON interfund_transfers
BEGIN SELECT RAISE(ABORT, 'LEDGER:TRANSFER_NO_DELETE'); END;

-- Policy (decided by the user, CR03): a fund's restricted flag can be edited ONLY while the fund has
-- no ledger entries at all. Once any line (draft, posted or reversed) touches the fund it is frozen
-- for good, so Zakat/Miskin money can never be turned into general money by flipping the flag
-- (that would drop the Tamleek and maker-checker rules). Accounts without lines do not count.
-- The pending-transfer check is kept as a second, independent guard.
DROP TRIGGER IF EXISTS fund_restriction_frozen;
CREATE TRIGGER fund_restriction_frozen BEFORE UPDATE OF is_restricted ON funds
WHEN NEW.is_restricted IS NOT OLD.is_restricted
 AND (EXISTS (SELECT 1 FROM journal_lines l WHERE l.fund_id = OLD.id)
      OR EXISTS (SELECT 1 FROM interfund_transfers t
                 WHERE t.from_fund_id = OLD.id AND t.status = 'pending_approval'))
BEGIN SELECT RAISE(ABORT, 'LEDGER:FUND_CHANGE_BLOCKED'); END;

-- I13c: while a transfer OUT of a restricted fund is pending approval, no active inst_admin of that tenant
--       may be demoted, disabled, re-assigned or removed. Otherwise one admin could demote the other,
--       claim 'solo_admin' and approve their own request. Escape hatch: cancel or reject the pending
--       request first (status change only; not blocked), then the membership change is allowed.
DROP TRIGGER IF EXISTS mem_admin_change_blocked;
CREATE TRIGGER mem_admin_change_blocked BEFORE UPDATE ON memberships
WHEN OLD.role = 'inst_admin' AND OLD.status = 'active'
 AND NOT (NEW.role = 'inst_admin' AND NEW.status = 'active'
          AND NEW.user_id IS OLD.user_id AND NEW.tenant_id IS OLD.tenant_id)
 AND EXISTS (SELECT 1 FROM interfund_transfers t JOIN funds f ON f.id = t.from_fund_id
             WHERE t.tenant_id = OLD.tenant_id AND t.status = 'pending_approval' AND f.is_restricted = 1)
BEGIN SELECT RAISE(ABORT, 'LEDGER:ADMIN_CHANGE_BLOCKED'); END;

DROP TRIGGER IF EXISTS mem_admin_delete_blocked;
CREATE TRIGGER mem_admin_delete_blocked BEFORE DELETE ON memberships
WHEN OLD.role = 'inst_admin' AND OLD.status = 'active'
 AND EXISTS (SELECT 1 FROM interfund_transfers t JOIN funds f ON f.id = t.from_fund_id
             WHERE t.tenant_id = OLD.tenant_id AND t.status = 'pending_approval' AND f.is_restricted = 1)
BEGIN SELECT RAISE(ABORT, 'LEDGER:ADMIN_CHANGE_BLOCKED'); END;

DROP TRIGGER IF EXISTS ift_final_immutable;
CREATE TRIGGER ift_final_immutable BEFORE UPDATE ON interfund_transfers
WHEN OLD.status IN ('posted','rejected','cancelled')
BEGIN SELECT RAISE(ABORT, 'LEDGER:TRANSFER_FINAL'); END;

-- ───────────── security / audit ─────────────

-- I14: audit log is append-only.
DROP TRIGGER IF EXISTS audit_no_update;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'LEDGER:AUDIT_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS audit_no_delete;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'LEDGER:AUDIT_IMMUTABLE'); END;

-- Super Admins can only impersonate non-super-admin users who are members of the tenant; max 30 min.
DROP TRIGGER IF EXISTS imp_before_insert;
CREATE TRIGGER imp_before_insert BEFORE INSERT ON impersonation_sessions
BEGIN
  SELECT RAISE(ABORT, 'SECURITY:NOT_SUPER_ADMIN')
  WHERE (SELECT is_super_admin FROM users WHERE id = NEW.actor_user_id) <> 1;
  SELECT RAISE(ABORT, 'SECURITY:TARGET_IS_SUPER_ADMIN')
  WHERE (SELECT is_super_admin FROM users WHERE id = NEW.target_user_id) = 1;
  SELECT RAISE(ABORT, 'SECURITY:TARGET_NOT_MEMBER')
  WHERE NOT EXISTS (SELECT 1 FROM memberships
                    WHERE tenant_id = NEW.tenant_id AND user_id = NEW.target_user_id AND status = 'active');
  SELECT RAISE(ABORT, 'SECURITY:IMPERSONATION_TOO_LONG')
  WHERE NEW.expires_at - NEW.started_at > 1800000;
END;

DROP TRIGGER IF EXISTS imp_no_delete;
CREATE TRIGGER imp_no_delete BEFORE DELETE ON impersonation_sessions
BEGIN SELECT RAISE(ABORT, 'SECURITY:IMPERSONATION_IMMUTABLE'); END;

-- Paper receipt book assignments are issued within the owning tenant.
DROP TRIGGER IF EXISTS rba_consistency;
CREATE TRIGGER rba_consistency BEFORE INSERT ON receipt_book_assignments
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID') WHERE NOT EXISTS (
    SELECT 1 FROM receipt_books b
    JOIN memberships m ON m.id = NEW.membership_id AND m.tenant_id = b.tenant_id
    JOIN memberships actor ON actor.user_id = NEW.assigned_by AND actor.tenant_id = b.tenant_id
    WHERE b.id = NEW.book_id AND b.tenant_id = NEW.tenant_id
      AND b.status <> 'completed'
      AND NEW.page_from >= b.page_from AND NEW.page_to = b.page_to
      AND m.status = 'active' AND actor.status = 'active'
  );
END;

DROP TRIGGER IF EXISTS rb_creator_consistency;
CREATE TRIGGER rb_creator_consistency BEFORE INSERT ON receipt_books
WHEN NOT EXISTS (
  SELECT 1 FROM memberships m WHERE m.user_id = NEW.created_by
    AND m.tenant_id = NEW.tenant_id AND m.status = 'active'
)
BEGIN SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID'); END;

DROP TRIGGER IF EXISTS rba_assignment_identity;
CREATE TRIGGER rba_assignment_identity BEFORE UPDATE ON receipt_book_assignments
WHEN OLD.id IS NOT NEW.id OR OLD.tenant_id IS NOT NEW.tenant_id OR OLD.book_id IS NOT NEW.book_id
  OR OLD.membership_id IS NOT NEW.membership_id OR OLD.page_from IS NOT NEW.page_from OR OLD.page_to IS NOT NEW.page_to
  OR OLD.assigned_by IS NOT NEW.assigned_by OR OLD.assigned_at IS NOT NEW.assigned_at OR OLD.status = 'returned'
  OR (NEW.status = 'returned' AND NOT EXISTS (
    SELECT 1 FROM memberships m WHERE m.user_id = NEW.returned_by
      AND m.tenant_id = NEW.tenant_id AND m.status = 'active'
  ))
BEGIN SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID'); END;

DROP TRIGGER IF EXISTS rb_identity;
CREATE TRIGGER rb_identity BEFORE UPDATE OF id, tenant_id, book_no, page_from, page_to, created_by, created_at ON receipt_books
BEGIN SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID'); END;

-- Per-tenant role permission overrides (CR14): only active inst_admin of that tenant may write,
-- locked capabilities are never grantable, and identity columns stay immutable.
DROP TRIGGER IF EXISTS rp_consistency_insert;
CREATE TRIGGER rp_consistency_insert BEFORE INSERT ON role_permissions
BEGIN
  SELECT RAISE(ABORT, 'SECURITY:ROLE_PERMISSION_INVALID')
  WHERE NEW.capability IN ('user.manage','transfer.manage','period.manage','goods.writeoff','receipt.rotate_link')
     OR NOT EXISTS (
       SELECT 1 FROM memberships m
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.updated_by
         AND m.role = 'inst_admin' AND m.status = 'active'
     );
END;

DROP TRIGGER IF EXISTS rp_consistency_update;
CREATE TRIGGER rp_consistency_update BEFORE UPDATE ON role_permissions
BEGIN
  SELECT RAISE(ABORT, 'SECURITY:ROLE_PERMISSION_INVALID')
  WHERE OLD.id IS NOT NEW.id OR OLD.tenant_id IS NOT NEW.tenant_id
     OR OLD.role IS NOT NEW.role OR OLD.capability IS NOT NEW.capability
     OR NEW.capability IN ('user.manage','transfer.manage','period.manage','goods.writeoff','receipt.rotate_link')
     OR NOT EXISTS (
       SELECT 1 FROM memberships m
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.updated_by
         AND m.role = 'inst_admin' AND m.status = 'active'
     );
END;

-- Late paper references preserve the immutability of posted entries.
DROP TRIGGER IF EXISTS rbl_consistency;
CREATE TRIGGER rbl_consistency BEFORE INSERT ON receipt_book_links
BEGIN
  SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID')
  WHERE NOT EXISTS (
    SELECT 1 FROM journal_entries e
    JOIN receipt_book_assignments a ON a.id = NEW.assignment_id AND a.tenant_id = NEW.tenant_id
    JOIN receipt_books b ON b.id = a.book_id AND b.tenant_id = a.tenant_id
    JOIN memberships holder ON holder.id = a.membership_id AND holder.tenant_id = a.tenant_id
    JOIN memberships actor ON actor.user_id = NEW.linked_by AND actor.tenant_id = a.tenant_id
    WHERE e.id = NEW.entry_id AND e.tenant_id = a.tenant_id AND e.status = 'posted'
      AND e.type IN ('income', 'expense', 'goods_receipt') AND e.receipt_book_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_entry_id = e.id AND r.tenant_id = e.tenant_id AND r.status = 'posted')
      AND b.id = NEW.book_id AND b.status = 'assigned' AND a.status = 'active' AND holder.status = 'active'
      AND actor.status = 'active' AND NEW.page BETWEEN a.page_from AND a.page_to
      AND (actor.role IN ('inst_admin', 'cashier') OR (actor.id = holder.id AND e.created_by = actor.user_id))
  );
  SELECT RAISE(ABORT, 'LEDGER:RECEIPT_PAGE_ALREADY_USED')
  WHERE EXISTS (SELECT 1 FROM journal_entries e WHERE e.tenant_id = NEW.tenant_id
    AND e.receipt_book_id = NEW.book_id AND e.slip_number = CAST(NEW.page AS TEXT) AND e.reverses_entry_id IS NULL);
END;

DROP TRIGGER IF EXISTS rbl_no_update;
CREATE TRIGGER rbl_no_update BEFORE UPDATE ON receipt_book_links
BEGIN SELECT RAISE(ABORT, 'LEDGER:POSTED_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS rbl_no_delete;
CREATE TRIGGER rbl_no_delete BEFORE DELETE ON receipt_book_links
BEGIN SELECT RAISE(ABORT, 'LEDGER:POSTED_IMMUTABLE'); END;

DROP TRIGGER IF EXISTS rb_terminal_status;
CREATE TRIGGER rb_terminal_status BEFORE UPDATE OF status ON receipt_books
WHEN (OLD.status = 'completed' AND NEW.status <> 'completed')
  OR (NEW.status = 'completed' AND EXISTS (
    SELECT 1 FROM receipt_book_assignments a
    WHERE a.tenant_id = OLD.tenant_id AND a.book_id = OLD.id AND a.status = 'active'
  ))
BEGIN SELECT RAISE(ABORT, 'LEDGER:RECEIPT_BOOK_INVALID'); END;
