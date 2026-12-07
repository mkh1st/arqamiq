CREATE TABLE `platform_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`invite_message_bn` text,
	`invite_message_en` text,
	`apk_download_url` text,
	`updated_by` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
