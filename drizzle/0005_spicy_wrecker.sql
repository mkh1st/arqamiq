ALTER TABLE `interfund_transfers` ADD `idempotency_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ift_idem_uq` ON `interfund_transfers` (`tenant_id`,`idempotency_key`);