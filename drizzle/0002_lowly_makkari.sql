ALTER TABLE `users` ADD `credit_balance` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `welcome_credit_granted_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `last_credit_request_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_ledger_reference_id_unique` ON `usage_ledger` (`reference_id`);--> statement-breakpoint
PRAGMA optimize;
