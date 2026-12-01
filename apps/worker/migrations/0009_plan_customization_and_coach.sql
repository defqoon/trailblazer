CREATE TABLE `plan_proposals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`thread_id` integer NOT NULL,
	`message_id` integer NOT NULL,
	`plan_id` integer NOT NULL,
	`summary` text NOT NULL,
	`changes` text NOT NULL,
	`preview` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`applied_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `chat_threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `chat_messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plan_proposals_thread` ON `plan_proposals` (`thread_id`);--> statement-breakpoint
CREATE TABLE `training_injuries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`body_part` text NOT NULL,
	`severity` text DEFAULT 'niggle' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`restrictions` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`reported_at` text NOT NULL,
	`resolved_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text
);
--> statement-breakpoint
CREATE INDEX `training_injuries_status` ON `training_injuries` (`status`);--> statement-breakpoint
ALTER TABLE `chat_threads` ADD `context` text;--> statement-breakpoint
ALTER TABLE `chat_threads` ADD `updated_at` text;--> statement-breakpoint
ALTER TABLE `plan_weeks` ADD `constraint_tag` text;--> statement-breakpoint
ALTER TABLE `plan_weeks` ADD `max_hours` real;--> statement-breakpoint
ALTER TABLE `plan_weeks` ADD `constraint_note` text DEFAULT '' NOT NULL;