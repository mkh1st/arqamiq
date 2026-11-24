CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`r2_key` text NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`width` integer,
	`height` integer,
	`uploaded_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "att_size_ck" CHECK("attachments"."size_bytes" > 0 AND "attachments"."size_bytes" <= 512000)
);
--> statement-breakpoint
CREATE INDEX `att_entity_idx` ON `attachments` (`tenant_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text,
	`actor_user_id` text,
	`effective_user_id` text,
	`actor_donor_id` text,
	`impersonation_session_id` text,
	`action` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`before` text,
	`after` text,
	`ip_address` text,
	`user_agent` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`effective_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`impersonation_session_id`) REFERENCES `impersonation_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_tenant_time_idx` ON `audit_logs` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_entity_idx` ON `audit_logs` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_imp_idx` ON `audit_logs` (`impersonation_session_id`);--> statement-breakpoint
CREATE TABLE `auth_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `auth_accounts_user_idx` ON `auth_accounts` (`user_id`);--> statement-breakpoint
CREATE TABLE `donor_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`donor_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `donor_sessions_token_uq` ON `donor_sessions` (`token_hash`);--> statement-breakpoint
CREATE TABLE `donors` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`donor_code` text NOT NULL,
	`name` text NOT NULL,
	`mobile` text,
	`address` text,
	`notes` text,
	`pin_hash` text,
	`pin_failed_attempts` integer DEFAULT 0 NOT NULL,
	`pin_locked_until` integer,
	`is_active` integer DEFAULT true NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `donors_code_uq` ON `donors` (`donor_code`);--> statement-breakpoint
CREATE INDEX `donors_tenant_mobile_idx` ON `donors` (`tenant_id`,`mobile`);--> statement-breakpoint
CREATE INDEX `donors_tenant_name_idx` ON `donors` (`tenant_id`,`name`);--> statement-breakpoint
CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`rating` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`admin_reply` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "fb_rating_ck" CHECK("feedback"."rating" IS NULL OR "feedback"."rating" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE INDEX `fb_status_idx` ON `feedback` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `feedback_votes` (
	`feedback_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`feedback_id`, `user_id`),
	FOREIGN KEY (`feedback_id`) REFERENCES `feedback`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `funds` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`name_bn` text,
	`is_default` integer DEFAULT false NOT NULL,
	`is_system` integer DEFAULT false NOT NULL,
	`is_restricted` integer DEFAULT false NOT NULL,
	`allow_overdraft` integer DEFAULT false NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `funds_tenant_code_uq` ON `funds` (`tenant_id`,`code`);--> statement-breakpoint
CREATE TABLE `goods_units` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`name_bn` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gu_tenant_code_uq` ON `goods_units` (`tenant_id`,`code`);--> statement-breakpoint
CREATE TABLE `head_funds` (
	`tenant_id` text NOT NULL,
	`head_id` text NOT NULL,
	`fund_id` text NOT NULL,
	PRIMARY KEY(`head_id`, `fund_id`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `head_subtypes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`head_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`name_bn` text,
	`is_active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subtypes_head_code_uq` ON `head_subtypes` (`head_id`,`code`);--> statement-breakpoint
CREATE TABLE `heads` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`kind` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`name_bn` text,
	`scope` text DEFAULT 'global' NOT NULL,
	`is_system` integer DEFAULT false NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "heads_kind_ck" CHECK("heads"."kind" IN ('income','expense'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `heads_tenant_code_uq` ON `heads` (`tenant_id`,`code`);--> statement-breakpoint
CREATE TABLE `impersonation_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_user_id` text NOT NULL,
	`target_user_id` text NOT NULL,
	`tenant_id` text NOT NULL,
	`reason` text NOT NULL,
	`mode` text DEFAULT 'read' NOT NULL,
	`elevated_at` integer,
	`elevation_reason` text,
	`started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`ended_at` integer,
	`ip_address` text,
	`user_agent` text,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "imp_reason_ck" CHECK(length(trim("impersonation_sessions"."reason")) >= 10),
	CONSTRAINT "imp_self_ck" CHECK("impersonation_sessions"."actor_user_id" <> "impersonation_sessions"."target_user_id"),
	CONSTRAINT "imp_write_ck" CHECK("impersonation_sessions"."mode" = 'read' OR ("impersonation_sessions"."elevated_at" IS NOT NULL AND length(trim(coalesce("impersonation_sessions"."elevation_reason",''))) >= 10))
);
--> statement-breakpoint
CREATE INDEX `imp_actor_idx` ON `impersonation_sessions` (`actor_user_id`);--> statement-breakpoint
CREATE INDEX `imp_tenant_idx` ON `impersonation_sessions` (`tenant_id`);--> statement-breakpoint
CREATE TABLE `interfund_transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`from_fund_id` text NOT NULL,
	`to_fund_id` text NOT NULL,
	`from_account_id` text NOT NULL,
	`to_account_id` text NOT NULL,
	`amount` integer NOT NULL,
	`reason` text NOT NULL,
	`tamleek_note` text,
	`tamleek_attachment_id` text,
	`approval_mode` text,
	`status` text DEFAULT 'pending_approval' NOT NULL,
	`requested_by` text NOT NULL,
	`approved_by` text,
	`admin_count_at_approval` integer,
	`decision_note` text,
	`entry_id` text,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`from_fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`to_fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`from_account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`to_account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tamleek_attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ift_amount_ck" CHECK("interfund_transfers"."amount" > 0),
	CONSTRAINT "ift_funds_ck" CHECK("interfund_transfers"."from_fund_id" <> "interfund_transfers"."to_fund_id"),
	CONSTRAINT "ift_reason_ck" CHECK(length(trim("interfund_transfers"."reason", ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) >= 5),
	CONSTRAINT "ift_posted_ck" CHECK("interfund_transfers"."status" <> 'posted' OR ("interfund_transfers"."entry_id" IS NOT NULL AND "interfund_transfers"."approved_by" IS NOT NULL AND "interfund_transfers"."approval_mode" IS NOT NULL AND "interfund_transfers"."admin_count_at_approval" IS NOT NULL)),
	CONSTRAINT "ift_tamleek_len_ck" CHECK("interfund_transfers"."tamleek_note" IS NULL OR length(trim("interfund_transfers"."tamleek_note", ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) >= 10)
);
--> statement-breakpoint
CREATE INDEX `ift_tenant_status_idx` ON `interfund_transfers` (`tenant_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `ift_entry_uq` ON `interfund_transfers` (`entry_id`);--> statement-breakpoint
CREATE TABLE `inventory_items` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`fund_id` text NOT NULL,
	`receipt_entry_id` text NOT NULL,
	`donor_id` text,
	`description` text NOT NULL,
	`unit_id` text NOT NULL,
	`quantity_milli` integer NOT NULL,
	`remaining_milli` integer NOT NULL,
	`estimated_value` integer,
	`book_value` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'received' NOT NULL,
	`location` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`receipt_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `goods_units`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ii_qty_ck" CHECK("inventory_items"."quantity_milli" > 0 AND "inventory_items"."remaining_milli" BETWEEN 0 AND "inventory_items"."quantity_milli"),
	CONSTRAINT "ii_value_ck" CHECK("inventory_items"."book_value" >= 0 AND ("inventory_items"."estimated_value" IS NULL OR "inventory_items"."estimated_value" >= 0))
);
--> statement-breakpoint
CREATE INDEX `ii_tenant_status_idx` ON `inventory_items` (`tenant_id`,`status`);--> statement-breakpoint
CREATE TABLE `inventory_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`item_id` text NOT NULL,
	`type` text NOT NULL,
	`quantity_milli` integer NOT NULL,
	`book_value_out` integer DEFAULT 0 NOT NULL,
	`proceeds` integer DEFAULT 0 NOT NULL,
	`entry_id` text,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`item_id`) REFERENCES `inventory_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "im_qty_ck" CHECK("inventory_movements"."quantity_milli" >= 0 AND "inventory_movements"."book_value_out" >= 0 AND "inventory_movements"."proceeds" >= 0)
);
--> statement-breakpoint
CREATE INDEX `im_item_idx` ON `inventory_movements` (`item_id`);--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`type` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`entry_date` text NOT NULL,
	`fiscal_year` integer NOT NULL,
	`fund_id` text,
	`head_id` text,
	`subtype_id` text,
	`donor_id` text,
	`payment_method_id` text,
	`amount` integer DEFAULT 0 NOT NULL,
	`is_in_kind` integer DEFAULT false NOT NULL,
	`memo` text,
	`payer_name` text,
	`reverses_entry_id` text,
	`reversal_reason` text,
	`idempotency_key` text NOT NULL,
	`created_by` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`impersonation_session_id` text,
	`posted_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`subtype_id`) REFERENCES `head_subtypes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reverses_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`impersonation_session_id`) REFERENCES `impersonation_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "je_amount_ck" CHECK("journal_entries"."amount" >= 0),
	CONSTRAINT "je_fy_ck" CHECK("journal_entries"."fiscal_year" = CAST(substr("journal_entries"."entry_date",1,4) AS INTEGER)),
	CONSTRAINT "je_reversal_ck" CHECK(("journal_entries"."type" = 'reversal') = ("journal_entries"."reverses_entry_id" IS NOT NULL) AND ("journal_entries"."type" <> 'reversal' OR length(trim(coalesce("journal_entries"."reversal_reason",''))) > 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `je_idem_uq` ON `journal_entries` (`tenant_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `je_reverses_uq` ON `journal_entries` (`reverses_entry_id`);--> statement-breakpoint
CREATE INDEX `je_tenant_date_idx` ON `journal_entries` (`tenant_id`,`entry_date`);--> statement-breakpoint
CREATE INDEX `je_donor_idx` ON `journal_entries` (`tenant_id`,`donor_id`);--> statement-breakpoint
CREATE INDEX `je_fund_head_idx` ON `journal_entries` (`tenant_id`,`fund_id`,`head_id`,`entry_date`);--> statement-breakpoint
CREATE TABLE `journal_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`account_id` text NOT NULL,
	`fund_id` text NOT NULL,
	`head_id` text,
	`debit` integer DEFAULT 0 NOT NULL,
	`credit` integer DEFAULT 0 NOT NULL,
	`memo` text,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "jl_nonneg_ck" CHECK("journal_lines"."debit" >= 0 AND "journal_lines"."credit" >= 0),
	CONSTRAINT "jl_one_side_ck" CHECK(("journal_lines"."debit" > 0) <> ("journal_lines"."credit" > 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jl_entry_line_uq` ON `journal_lines` (`entry_id`,`line_no`);--> statement-breakpoint
CREATE INDEX `jl_account_idx` ON `journal_lines` (`account_id`);--> statement-breakpoint
CREATE INDEX `jl_tenant_fund_idx` ON `journal_lines` (`tenant_id`,`fund_id`);--> statement-breakpoint
CREATE TABLE `ledger_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`fund_id` text NOT NULL,
	`type` text NOT NULL,
	`head_id` text,
	`payment_method_id` text,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`balance` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "la_type_ck" CHECK("ledger_accounts"."type" IN ('asset_cash','asset_bank','asset_mobile','asset_inventory','equity_interfund','equity_opening','income','expense')),
	CONSTRAINT "la_head_ck" CHECK("ledger_accounts"."type" NOT IN ('income','expense') OR "ledger_accounts"."head_id" IS NOT NULL),
	CONSTRAINT "la_pm_ck" CHECK("ledger_accounts"."type" NOT IN ('asset_bank','asset_mobile') OR "ledger_accounts"."payment_method_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `la_tenant_key_uq` ON `ledger_accounts` (`tenant_id`,`key`);--> statement-breakpoint
CREATE INDEX `la_fund_idx` ON `ledger_accounts` (`tenant_id`,`fund_id`);--> statement-breakpoint
CREATE TABLE `member_head_scopes` (
	`tenant_id` text NOT NULL,
	`membership_id` text NOT NULL,
	`head_id` text NOT NULL,
	PRIMARY KEY(`membership_id`, `head_id`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`invited_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "memberships_role_ck" CHECK("memberships"."role" IN ('inst_admin','cashier','collector'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memberships_tenant_user_uq` ON `memberships` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `memberships_user_idx` ON `memberships` (`user_id`);--> statement-breakpoint
CREATE TABLE `payment_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`payment_method_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_ref` text,
	`provider_txn_id` text,
	`amount` integer NOT NULL,
	`fund_id` text NOT NULL,
	`head_id` text NOT NULL,
	`subtype_id` text,
	`donor_id` text,
	`pledge_id` text,
	`payer_mobile` text,
	`status` text DEFAULT 'created' NOT NULL,
	`raw_payload` text,
	`entry_id` text,
	`reconciled_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`subtype_id`) REFERENCES `head_subtypes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pledge_id`) REFERENCES `pledges`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reconciled_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pi_amount_ck" CHECK("payment_intents"."amount" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pi_provider_txn_uq` ON `payment_intents` (`provider`,`provider_txn_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `pi_entry_uq` ON `payment_intents` (`entry_id`);--> statement-breakpoint
CREATE INDEX `pi_tenant_status_idx` ON `payment_intents` (`tenant_id`,`status`);--> statement-breakpoint
CREATE TABLE `payment_methods` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`type` text NOT NULL,
	`label` text NOT NULL,
	`account_number` text,
	`config_encrypted` text,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `pm_tenant_idx` ON `payment_methods` (`tenant_id`);--> statement-breakpoint
CREATE TABLE `period_locks` (
	`tenant_id` text NOT NULL,
	`period` text NOT NULL,
	`locked_by` text NOT NULL,
	`locked_at` integer NOT NULL,
	PRIMARY KEY(`tenant_id`, `period`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`locked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pledge_allocations` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`pledge_period_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`amount` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`pledge_period_id`) REFERENCES `pledge_periods`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pa_amount_ck" CHECK("pledge_allocations"."amount" <> 0)
);
--> statement-breakpoint
CREATE INDEX `pa_period_idx` ON `pledge_allocations` (`pledge_period_id`);--> statement-breakpoint
CREATE INDEX `pa_entry_idx` ON `pledge_allocations` (`entry_id`);--> statement-breakpoint
CREATE TABLE `pledge_periods` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`pledge_id` text NOT NULL,
	`period` text NOT NULL,
	`due_amount` integer NOT NULL,
	`paid_amount` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'unpaid' NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`pledge_id`) REFERENCES `pledges`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "pp_paid_ck" CHECK("pledge_periods"."paid_amount" >= 0 AND "pledge_periods"."paid_amount" <= "pledge_periods"."due_amount")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pp_pledge_period_uq` ON `pledge_periods` (`pledge_id`,`period`);--> statement-breakpoint
CREATE INDEX `pp_tenant_status_idx` ON `pledge_periods` (`tenant_id`,`status`);--> statement-breakpoint
CREATE TABLE `pledges` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`donor_id` text NOT NULL,
	`fund_id` text NOT NULL,
	`head_id` text NOT NULL,
	`subtype_id` text,
	`frequency` text NOT NULL,
	`amount` integer NOT NULL,
	`start_period` text NOT NULL,
	`end_period` text,
	`status` text DEFAULT 'active' NOT NULL,
	`notes` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`subtype_id`) REFERENCES `head_subtypes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pledges_amount_ck" CHECK("pledges"."amount" > 0),
	CONSTRAINT "pledges_period_ck" CHECK(("pledges"."frequency" = 'monthly' AND length("pledges"."start_period") = 7) OR ("pledges"."frequency" = 'yearly' AND length("pledges"."start_period") = 4))
);
--> statement-breakpoint
CREATE INDEX `pledges_tenant_donor_idx` ON `pledges` (`tenant_id`,`donor_id`);--> statement-breakpoint
CREATE TABLE `rate_limits` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`last_request` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_limits_key_uq` ON `rate_limits` (`key`);--> statement-breakpoint
CREATE TABLE `receipt_sequences` (
	`tenant_id` text NOT NULL,
	`year` integer NOT NULL,
	`last_no` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`tenant_id`, `year`),
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`year` integer NOT NULL,
	`seq` integer NOT NULL,
	`receipt_no` text NOT NULL,
	`donor_id` text,
	`share_token` text NOT NULL,
	`pdf_key` text,
	`voided_by_entry_id` text,
	`issued_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`voided_by_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `receipts_entry_uq` ON `receipts` (`entry_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `receipts_no_uq` ON `receipts` (`tenant_id`,`receipt_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `receipts_seq_uq` ON `receipts` (`tenant_id`,`year`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `receipts_share_uq` ON `receipts` (`share_token`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`active_tenant_id` text,
	`impersonation_session_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`active_tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`impersonation_session_id`) REFERENCES `impersonation_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_uq` ON `sessions` (`token`);--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `tenants` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`name_bn` text,
	`mobile` text NOT NULL,
	`email` text,
	`address` text NOT NULL,
	`logo_key` text,
	`receipt_prefix` text DEFAULT 'AQ' NOT NULL,
	`default_locale` text DEFAULT 'bn' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tenants_slug_uq` ON `tenants` (`slug`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`mobile` text,
	`image` text,
	`locale` text DEFAULT 'bn' NOT NULL,
	`is_super_admin` integer DEFAULT false NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_uq` ON `users` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_mobile_uq` ON `users` (`mobile`);--> statement-breakpoint
CREATE TABLE `verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE VIEW `v_fund_balances` AS SELECT f.tenant_id AS tenant_id, f.id AS fund_id,
        COALESCE(SUM(CASE WHEN a.type IN ('asset_cash','asset_bank','asset_mobile') THEN a.balance END),0) AS liquid,
        COALESCE(SUM(CASE WHEN a.type = 'asset_inventory' THEN a.balance END),0) AS inventory
      FROM funds f LEFT JOIN ledger_accounts a ON a.fund_id = f.id
      GROUP BY f.tenant_id, f.id;