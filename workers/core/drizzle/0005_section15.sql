CREATE TABLE `deletion_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`subject` text NOT NULL,
	`declaration` text NOT NULL,
	`request` text,
	`task` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`received_at` text NOT NULL,
	`done_at` text,
	`done_by` text
);
--> statement-breakpoint
CREATE INDEX `deletion_tasks_app` ON `deletion_tasks` (`app`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `deletion_tasks_status` ON `deletion_tasks` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `deletion_tasks_request` ON `deletion_tasks` (`request`);--> statement-breakpoint
CREATE TABLE `waiting_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`app` text,
	`body` text NOT NULL,
	`since` text NOT NULL,
	`attempts` integer NOT NULL,
	`next_try_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `waiting_messages_next` ON `waiting_messages` (`next_try_at`,`since`);--> statement-breakpoint
CREATE TABLE `waiting_reports` (
	`app` text NOT NULL,
	`source` text NOT NULL,
	`waiting` integer NOT NULL,
	`since` text,
	`reported_at` text NOT NULL,
	`received_at` text NOT NULL,
	PRIMARY KEY(`app`, `source`)
);
--> statement-breakpoint
ALTER TABLE `apps` ADD `ask_again_lead` text DEFAULT 'P90D' NOT NULL;--> statement-breakpoint
ALTER TABLE `requests` ADD `reported_status` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `expected_tasks` integer;