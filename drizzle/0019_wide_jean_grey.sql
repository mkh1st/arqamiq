CREATE TABLE `receipt_book_links` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`book_id` text NOT NULL,
	`assignment_id` text NOT NULL,
	`page` integer NOT NULL,
	`linked_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`book_id`) REFERENCES `receipt_books`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignment_id`) REFERENCES `receipt_book_assignments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`linked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rbl_entry_uq` ON `receipt_book_links` (`entry_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `rbl_page_uq` ON `receipt_book_links` (`tenant_id`,`book_id`,`page`);--> statement-breakpoint
CREATE INDEX `rbl_assignment_idx` ON `receipt_book_links` (`tenant_id`,`assignment_id`);