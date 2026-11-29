CREATE TABLE `ai_usage_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pt_date` text NOT NULL,
	`operation` text NOT NULL,
	`model` text NOT NULL,
	`prompt_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'ok' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_usage_pt_date` ON `ai_usage_log` (`pt_date`);