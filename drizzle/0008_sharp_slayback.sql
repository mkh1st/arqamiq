CREATE TABLE `loan_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`loan_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`amount` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`loan_id`) REFERENCES `loans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "lp_amount_ck" CHECK("loan_payments"."amount" <> 0)
);
--> statement-breakpoint
CREATE INDEX `lp_tenant_loan_idx` ON `loan_payments` (`tenant_id`,`loan_id`);--> statement-breakpoint
CREATE INDEX `lp_entry_idx` ON `loan_payments` (`entry_id`);