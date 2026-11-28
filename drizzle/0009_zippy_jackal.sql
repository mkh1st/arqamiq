CREATE TABLE `integrity_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text,
	`check` text NOT NULL,
	`details` text NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ia_unresolved_idx` ON `integrity_alerts` (`resolved_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `ia_tenant_idx` ON `integrity_alerts` (`tenant_id`);