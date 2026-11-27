DROP INDEX `donors_code_uq`;--> statement-breakpoint
ALTER TABLE `donors` ADD `name_bn` text;--> statement-breakpoint
ALTER TABLE `donors` ADD `email` text;--> statement-breakpoint
CREATE UNIQUE INDEX `donors_tenant_code_uq` ON `donors` (`tenant_id`,`donor_code`);