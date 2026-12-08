-- Replace the legacy assignment-only register. Historical entries and slips are preserved.
DROP TABLE `receipt_books`;--> statement-breakpoint
CREATE TABLE `receipt_books` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`book_no` text NOT NULL,
	`page_from` integer NOT NULL,
	`page_to` integer NOT NULL,
	`total_collected_amount` integer DEFAULT 0 NOT NULL,
	`created_by` text NOT NULL,
	`status` text DEFAULT 'available' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "receipt_books_pages_ck" CHECK("receipt_books"."page_from" >= 1 AND "receipt_books"."page_to" >= "receipt_books"."page_from"),
	CONSTRAINT "receipt_books_status_ck" CHECK("receipt_books"."status" IN ('available', 'assigned', 'completed')),
	CONSTRAINT "receipt_books_amount_ck" CHECK("receipt_books"."total_collected_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE `receipt_book_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`book_id` text NOT NULL,
	`membership_id` text NOT NULL,
	`page_from` integer NOT NULL,
	`page_to` integer NOT NULL,
	`amount_collected` integer,
	`last_used_page` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`assigned_by` text NOT NULL,
	`assigned_at` integer NOT NULL,
	`returned_by` text,
	`returned_at` integer,
	`return_note` text,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`book_id`) REFERENCES `receipt_books`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`returned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "rba_pages_ck" CHECK("receipt_book_assignments"."page_from" >= 1 AND "receipt_book_assignments"."page_to" >= "receipt_book_assignments"."page_from" AND ("receipt_book_assignments"."last_used_page" IS NULL OR "receipt_book_assignments"."last_used_page" BETWEEN "receipt_book_assignments"."page_from" AND "receipt_book_assignments"."page_to")),
	CONSTRAINT "rba_status_ck" CHECK(("receipt_book_assignments"."status" = 'active' AND "receipt_book_assignments"."amount_collected" IS NULL AND "receipt_book_assignments"."last_used_page" IS NULL AND "receipt_book_assignments"."returned_by" IS NULL AND "receipt_book_assignments"."returned_at" IS NULL AND "receipt_book_assignments"."return_note" IS NULL) OR ("receipt_book_assignments"."status" = 'returned' AND "receipt_book_assignments"."amount_collected" IS NOT NULL AND "receipt_book_assignments"."amount_collected" >= 0 AND "receipt_book_assignments"."last_used_page" IS NOT NULL AND "receipt_book_assignments"."returned_by" IS NOT NULL AND "receipt_book_assignments"."returned_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rba_active_book_uq` ON `receipt_book_assignments` (`book_id`) WHERE "receipt_book_assignments"."status" = 'active';--> statement-breakpoint
CREATE INDEX `rba_tenant_member_idx` ON `receipt_book_assignments` (`tenant_id`,`membership_id`,`status`);--> statement-breakpoint
CREATE INDEX `rba_tenant_book_idx` ON `receipt_book_assignments` (`tenant_id`,`book_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `receipt_books_tenant_book_uq` ON `receipt_books` (`tenant_id`,`book_no`);--> statement-breakpoint
CREATE INDEX `receipt_books_tenant_pages_idx` ON `receipt_books` (`tenant_id`,`page_from`,`page_to`);--> statement-breakpoint
ALTER TABLE `journal_entries` ADD `receipt_book_id` text REFERENCES receipt_books(id);--> statement-breakpoint
ALTER TABLE `journal_entries` ADD `receipt_book_assignment_id` text REFERENCES receipt_book_assignments(id);--> statement-breakpoint
CREATE UNIQUE INDEX `je_receipt_book_page_uq` ON `journal_entries` (`tenant_id`,`receipt_book_id`,`slip_number`) WHERE "journal_entries"."receipt_book_id" IS NOT NULL AND "journal_entries"."reverses_entry_id" IS NULL;--> statement-breakpoint
CREATE INDEX `je_receipt_book_assignment_idx` ON `journal_entries` (`tenant_id`,`receipt_book_assignment_id`) WHERE "journal_entries"."receipt_book_assignment_id" IS NOT NULL;