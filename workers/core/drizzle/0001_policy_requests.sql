CREATE TABLE `archive_segments` (
	`from_seq` integer PRIMARY KEY NOT NULL,
	`to_seq` integer NOT NULL,
	`prev_hash` text NOT NULL,
	`head_hash` text NOT NULL,
	`object_key` text NOT NULL,
	`object_hash` text NOT NULL,
	`archived_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `section_placements` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`app` text,
	`document` text NOT NULL,
	`locale` text,
	`regions` text,
	`position` text NOT NULL,
	`sort` integer NOT NULL,
	`hash` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `section_placements_document` ON `section_placements` (`document`);--> statement-breakpoint
CREATE TABLE `seen_tokens` (
	`key` text PRIMARY KEY NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `seen_tokens_expires` ON `seen_tokens` (`expires_at`);--> statement-breakpoint
ALTER TABLE `policy_versions` ADD `rejected_by` text;--> statement-breakpoint
ALTER TABLE `sections` ADD `source` text;--> statement-breakpoint
CREATE INDEX `events_subject` ON `events` (`subject`,`seq`);--> statement-breakpoint
CREATE INDEX `events_received` ON `events` (`received_at`);