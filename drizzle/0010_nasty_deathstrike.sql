CREATE TABLE `donor_payment_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`donor_id` text NOT NULL,
	`payment_method_id` text NOT NULL,
	`reference` text NOT NULL,
	`amount` integer NOT NULL,
	`note` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`intent_id` text,
	`reviewed_by` text,
	`reviewed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`donor_id`) REFERENCES `donors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`intent_id`) REFERENCES `payment_intents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "donor_report_amount_ck" CHECK("donor_payment_reports"."amount" > 0),
	CONSTRAINT "donor_report_accepted_ck" CHECK(("donor_payment_reports"."status" = 'accepted') = ("donor_payment_reports"."intent_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `donor_report_tenant_status_idx` ON `donor_payment_reports` (`tenant_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `donor_report_reference_uq` ON `donor_payment_reports` (`tenant_id`,`donor_id`,`payment_method_id`,`reference`);--> statement-breakpoint
ALTER TABLE `payment_methods` ADD `donor_transfer_enabled` integer DEFAULT false NOT NULL;