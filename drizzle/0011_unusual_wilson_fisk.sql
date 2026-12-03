PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_impersonation_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_user_id` text NOT NULL,
	`target_user_id` text NOT NULL,
	`tenant_id` text NOT NULL,
	`reason` text NOT NULL,
	`mode` text DEFAULT 'read' NOT NULL,
	`elevated_at` integer,
	`elevation_reason` text,
	`started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`ended_at` integer,
	`ip_address` text,
	`user_agent` text,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "imp_reason_ck" CHECK(length(trim("__new_impersonation_sessions"."reason", ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) >= 10),
	CONSTRAINT "imp_self_ck" CHECK("__new_impersonation_sessions"."actor_user_id" <> "__new_impersonation_sessions"."target_user_id"),
	CONSTRAINT "imp_write_ck" CHECK("__new_impersonation_sessions"."mode" = 'read' OR ("__new_impersonation_sessions"."elevated_at" IS NOT NULL AND length(trim(coalesce("__new_impersonation_sessions"."elevation_reason",''), ' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(133) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8203) || char(8204) || char(8205) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279))) >= 10))
);
--> statement-breakpoint
INSERT INTO `__new_impersonation_sessions`("id", "actor_user_id", "target_user_id", "tenant_id", "reason", "mode", "elevated_at", "elevation_reason", "started_at", "expires_at", "ended_at", "ip_address", "user_agent") SELECT "id", "actor_user_id", "target_user_id", "tenant_id", "reason", "mode", "elevated_at", "elevation_reason", "started_at", "expires_at", "ended_at", "ip_address", "user_agent" FROM `impersonation_sessions`;--> statement-breakpoint
DROP TABLE `impersonation_sessions`;--> statement-breakpoint
ALTER TABLE `__new_impersonation_sessions` RENAME TO `impersonation_sessions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `imp_actor_idx` ON `impersonation_sessions` (`actor_user_id`);--> statement-breakpoint
CREATE INDEX `imp_tenant_idx` ON `impersonation_sessions` (`tenant_id`);