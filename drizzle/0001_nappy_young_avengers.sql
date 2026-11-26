PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_journal_entries` (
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
	CONSTRAINT "je_amount_ck" CHECK("__new_journal_entries"."amount" >= 0),
	CONSTRAINT "je_fy_ck" CHECK("__new_journal_entries"."fiscal_year" = CAST(substr("__new_journal_entries"."entry_date",1,4) AS INTEGER)),
	CONSTRAINT "je_reversal_ck" CHECK(("__new_journal_entries"."type" = 'reversal') = ("__new_journal_entries"."reverses_entry_id" IS NOT NULL) AND ("__new_journal_entries"."type" <> 'reversal' OR length(trim(coalesce("__new_journal_entries"."reversal_reason",''), ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) > 0))
);
--> statement-breakpoint
INSERT INTO `__new_journal_entries`("id", "tenant_id", "type", "status", "entry_date", "fiscal_year", "fund_id", "head_id", "subtype_id", "donor_id", "payment_method_id", "amount", "is_in_kind", "memo", "payer_name", "reverses_entry_id", "reversal_reason", "idempotency_key", "created_by", "actor_user_id", "impersonation_session_id", "posted_at", "created_at") SELECT "id", "tenant_id", "type", "status", "entry_date", "fiscal_year", "fund_id", "head_id", "subtype_id", "donor_id", "payment_method_id", "amount", "is_in_kind", "memo", "payer_name", "reverses_entry_id", "reversal_reason", "idempotency_key", "created_by", "actor_user_id", "impersonation_session_id", "posted_at", "created_at" FROM `journal_entries`;--> statement-breakpoint
DROP TABLE `journal_entries`;--> statement-breakpoint
ALTER TABLE `__new_journal_entries` RENAME TO `journal_entries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `je_idem_uq` ON `journal_entries` (`tenant_id`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `je_reverses_uq` ON `journal_entries` (`reverses_entry_id`);--> statement-breakpoint
CREATE INDEX `je_tenant_date_idx` ON `journal_entries` (`tenant_id`,`entry_date`);--> statement-breakpoint
CREATE INDEX `je_donor_idx` ON `journal_entries` (`tenant_id`,`donor_id`);--> statement-breakpoint
CREATE INDEX `je_fund_head_idx` ON `journal_entries` (`tenant_id`,`fund_id`,`head_id`,`entry_date`);