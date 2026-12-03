CREATE TABLE `integrity_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`method` text NOT NULL,
	`status` text NOT NULL,
	`scanned_tenants` integer DEFAULT 0 NOT NULL,
	`alerts_created` integer DEFAULT 0 NOT NULL,
	`last_cursor` text,
	`duration_ms` integer,
	`stage` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `ir_started_idx` ON `integrity_runs` (`started_at`);