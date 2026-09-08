CREATE TABLE `admin_audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`request_fingerprint` text NOT NULL,
	`admin_telegram_user_id` text NOT NULL,
	`action` text NOT NULL,
	`table_name` text NOT NULL,
	`record_id` text NOT NULL,
	`before_json` text NOT NULL,
	`after_json` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_audit_logs_request_id_unique` ON `admin_audit_logs` (`request_id`);--> statement-breakpoint
CREATE INDEX `admin_audit_logs_admin_created_idx` ON `admin_audit_logs` (`admin_telegram_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `admin_audit_logs_record_idx` ON `admin_audit_logs` (`table_name`,`record_id`);--> statement-breakpoint
ALTER TABLE `characters` ADD `admin_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `characters` ADD `last_admin_request_id` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `admin_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `last_admin_request_id` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `admin_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `last_admin_request_id` text;--> statement-breakpoint
ALTER TABLE `reports` ADD `admin_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `reports` ADD `last_admin_request_id` text;--> statement-breakpoint
ALTER TABLE `users` ADD `admin_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `last_admin_request_id` text;
--> statement-breakpoint
PRAGMA optimize;
