CREATE TABLE `conversation_states` (
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`last_mutation_id` text,
	PRIMARY KEY(`user_id`, `character_id`)
);
