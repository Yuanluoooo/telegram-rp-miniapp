CREATE TABLE `branch_messages` (
	`branch_id` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`branch_id`, `message_id`),
	FOREIGN KEY (`branch_id`) REFERENCES `chat_branches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `branch_messages_message_idx` ON `branch_messages` (`message_id`);--> statement-breakpoint
CREATE TABLE `chat_branches` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`parent_branch_id` text NOT NULL,
	`target_message_id` text NOT NULL,
	`action` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_branches_conversation_idx` ON `chat_branches` (`conversation_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `active_branch_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `branch_id` text DEFAULT '' NOT NULL;