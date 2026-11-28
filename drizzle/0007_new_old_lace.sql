CREATE TABLE `parties` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`type` text NOT NULL,
	`name` text NOT NULL,
	`name_bn` text,
	`mobile` text,
	`address` text,
	`notes` text,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "parties_type_ck" CHECK("parties"."type" IN ('person','bank','org'))
);
--> statement-breakpoint
CREATE INDEX `parties_tenant_idx` ON `parties` (`tenant_id`);--> statement-breakpoint
CREATE TABLE `loans` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`direction` text NOT NULL,
	`party_id` text NOT NULL,
	`fund_id` text NOT NULL,
	`principal` integer NOT NULL,
	`repaid_amount` integer DEFAULT 0 NOT NULL,
	`opened_on` text NOT NULL,
	`due_on` text,
	`status` text DEFAULT 'open' NOT NULL,
	`note` text,
	`open_entry_id` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`party_id`) REFERENCES `parties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`open_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "loans_principal_ck" CHECK("loans"."principal" > 0),
	CONSTRAINT "loans_repaid_ck" CHECK("loans"."repaid_amount" >= 0 AND "loans"."repaid_amount" <= "loans"."principal"),
	CONSTRAINT "loans_dir_ck" CHECK("loans"."direction" IN ('borrow','lend'))
);
--> statement-breakpoint
CREATE INDEX `loans_tenant_party_idx` ON `loans` (`tenant_id`,`party_id`);--> statement-breakpoint
DROP VIEW IF EXISTS `v_fund_balances`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ledger_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`fund_id` text NOT NULL,
	`type` text NOT NULL,
	`head_id` text,
	`payment_method_id` text,
	`party_id` text,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`balance` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`head_id`) REFERENCES `heads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`party_id`) REFERENCES `parties`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "la_type_ck" CHECK("__new_ledger_accounts"."type" IN ('asset_cash','asset_bank','asset_mobile','asset_inventory','asset_receivable','liability_loan','equity_interfund','equity_opening','income','expense')),
	CONSTRAINT "la_head_ck" CHECK("__new_ledger_accounts"."type" NOT IN ('income','expense') OR "__new_ledger_accounts"."head_id" IS NOT NULL),
	CONSTRAINT "la_pm_ck" CHECK("__new_ledger_accounts"."type" NOT IN ('asset_bank','asset_mobile') OR "__new_ledger_accounts"."payment_method_id" IS NOT NULL),
	CONSTRAINT "la_party_ck" CHECK("__new_ledger_accounts"."type" NOT IN ('liability_loan','asset_receivable') OR "__new_ledger_accounts"."party_id" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_ledger_accounts`("id", "tenant_id", "fund_id", "type", "head_id", "payment_method_id", "party_id", "key", "name", "balance", "created_at") SELECT "id", "tenant_id", "fund_id", "type", "head_id", "payment_method_id", NULL, "key", "name", "balance", "created_at" FROM `ledger_accounts`;--> statement-breakpoint
DROP TABLE `ledger_accounts`;--> statement-breakpoint
ALTER TABLE `__new_ledger_accounts` RENAME TO `ledger_accounts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `la_tenant_key_uq` ON `ledger_accounts` (`tenant_id`,`key`);--> statement-breakpoint
CREATE INDEX `la_fund_idx` ON `ledger_accounts` (`tenant_id`,`fund_id`);--> statement-breakpoint
CREATE VIEW `v_fund_balances` AS SELECT f.tenant_id AS tenant_id, f.id AS fund_id,
        COALESCE(SUM(CASE WHEN a.type IN ('asset_cash','asset_bank','asset_mobile') THEN a.balance END),0) AS liquid,
        COALESCE(SUM(CASE WHEN a.type = 'asset_inventory' THEN a.balance END),0) AS inventory,
        COALESCE(SUM(CASE WHEN a.type = 'liability_loan' THEN -a.balance END),0) AS payable,
        COALESCE(SUM(CASE WHEN a.type = 'asset_receivable' THEN a.balance END),0) AS receivable
      FROM funds f LEFT JOIN ledger_accounts a ON a.fund_id = f.id
      GROUP BY f.tenant_id, f.id;