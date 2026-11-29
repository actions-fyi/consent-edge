CREATE TABLE `apps` (
	`id` text PRIMARY KEY NOT NULL,
	`jwks_url` text NOT NULL,
	`base_url` text,
	`ci_trust` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `digest_buckets` (
	`app` text NOT NULL,
	`bucket` integer NOT NULL,
	`digest` text NOT NULL,
	`subjects` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`app`, `bucket`)
);
--> statement-breakpoint
CREATE TABLE `digests` (
	`app` text NOT NULL,
	`bucket` integer NOT NULL,
	`subject` text NOT NULL,
	`digest` text NOT NULL,
	`events` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`app`, `bucket`, `subject`)
);
--> statement-breakpoint
CREATE TABLE `events` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`app` text NOT NULL,
	`subject` text NOT NULL,
	`type` text NOT NULL,
	`purpose` text,
	`document` text,
	`request` text,
	`occurred_at` text NOT NULL,
	`received_at` text NOT NULL,
	`body` text NOT NULL,
	`prev_hash` text NOT NULL,
	`entry_hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `events_app_id` ON `events` (`app`,`id`);--> statement-breakpoint
CREATE INDEX `events_app_subject` ON `events` (`app`,`subject`,`occurred_at`,`id`);--> statement-breakpoint
CREATE TABLE `grants` (
	`app` text NOT NULL,
	`subject` text NOT NULL,
	`purpose` text NOT NULL,
	`state` text NOT NULL,
	`revision` integer NOT NULL,
	`event` text NOT NULL,
	`occurred_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`app`, `subject`, `purpose`)
);
--> statement-breakpoint
CREATE TABLE `manifests` (
	`hash` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`commit` text NOT NULL,
	`body` text NOT NULL,
	`tier` text,
	`minimum_tier` text,
	`submitted_at` text NOT NULL,
	`published_at` text
);
--> statement-breakpoint
CREATE INDEX `manifests_app_published` ON `manifests` (`app`,`published_at`);--> statement-breakpoint
CREATE TABLE `policy_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`document` text NOT NULL,
	`locale` text NOT NULL,
	`region` text NOT NULL,
	`manifest` text NOT NULL,
	`body` text NOT NULL,
	`state` text NOT NULL,
	`tier` text NOT NULL,
	`revision` integer NOT NULL,
	`effective_at` text NOT NULL,
	`created_at` text NOT NULL,
	`approved_at` text,
	`approved_by` text,
	`published_at` text,
	`rejected_at` text
);
--> statement-breakpoint
CREATE INDEX `policy_versions_app_document` ON `policy_versions` (`app`,`document`,`state`);--> statement-breakpoint
CREATE INDEX `policy_versions_state_effective` ON `policy_versions` (`state`,`effective_at`);--> statement-breakpoint
CREATE TABLE `purpose_settings` (
	`purpose` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `purposes` (
	`app` text NOT NULL,
	`purpose` text NOT NULL,
	`first_manifest` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`app`, `purpose`)
);
--> statement-breakpoint
CREATE TABLE `requests` (
	`id` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`subject` text NOT NULL,
	`kind` text NOT NULL,
	`purpose` text,
	`status` text NOT NULL,
	`deadline` text NOT NULL,
	`app_request_id` text,
	`event` text,
	`completion_event` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`completed_at` text
);
--> statement-breakpoint
CREATE INDEX `requests_app_subject` ON `requests` (`app`,`subject`);--> statement-breakpoint
CREATE INDEX `requests_status_deadline` ON `requests` (`status`,`deadline`);--> statement-breakpoint
CREATE TABLE `sections` (
	`hash` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`owner` text NOT NULL,
	`app` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
