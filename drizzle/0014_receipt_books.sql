CREATE TABLE `receipt_books` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`membership_id` text NOT NULL,
	`book_number` text NOT NULL,
	`page_from` integer NOT NULL,
	`page_to` integer NOT NULL,
	`assigned_by` text NOT NULL,
	`status` text DEFAULT 'current' NOT NULL,
	`created_at` integer NOT NULL,
	`returned_at` integer,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "receipt_books_pages_ck" CHECK("receipt_books"."page_from" >= 1 AND "receipt_books"."page_to" >= "receipt_books"."page_from"),
	CONSTRAINT "receipt_books_status_ck" CHECK(("receipt_books"."status" = 'current' AND "receipt_books"."returned_at" IS NULL) OR ("receipt_books"."status" = 'done' AND "receipt_books"."returned_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `receipt_books_tenant_book_idx` ON `receipt_books` (`tenant_id`,`book_number`);--> statement-breakpoint
CREATE INDEX `receipt_books_tenant_member_idx` ON `receipt_books` (`tenant_id`,`membership_id`);