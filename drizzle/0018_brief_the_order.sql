CREATE TABLE `role_permissions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`role` text NOT NULL,
	`capability` text NOT NULL,
	`allowed` integer NOT NULL,
	`unconditional` integer DEFAULT false NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "rp_role_ck" CHECK("role_permissions"."role" IN ('cashier','collector'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rp_tenant_role_cap_uq` ON `role_permissions` (`tenant_id`,`role`,`capability`);--> statement-breakpoint
CREATE INDEX `rp_tenant_idx` ON `role_permissions` (`tenant_id`);