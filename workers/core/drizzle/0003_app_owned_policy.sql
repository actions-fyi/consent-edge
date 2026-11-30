CREATE TABLE `consent_proofs` (
	`app` text NOT NULL,
	`event` text NOT NULL,
	`subject` text NOT NULL,
	`proof` text NOT NULL,
	`receipt` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`app`, `event`)
);
--> statement-breakpoint
CREATE INDEX `consent_proofs_subject` ON `consent_proofs` (`app`,`subject`);--> statement-breakpoint
CREATE TABLE `csp_violations` (
	`key` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`directive` text NOT NULL,
	`host` text,
	`path` text,
	`keyword` text,
	`page` text NOT NULL,
	`enforced` integer NOT NULL,
	`count` integer NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `csp_violations_app` ON `csp_violations` (`app`,`last_seen_at`);--> statement-breakpoint
CREATE TABLE `drift_reports` (
	`key` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`kind` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`declarations` text NOT NULL,
	`policy_version` integer,
	`count` integer NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `drift_reports_app` ON `drift_reports` (`app`,`last_seen_at`);--> statement-breakpoint
CREATE TABLE `findings` (
	`key` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`kind` text NOT NULL,
	`decision` text NOT NULL,
	`name` text,
	`pattern` text,
	`declaration` text,
	`host` text,
	`path` text NOT NULL,
	`source` text NOT NULL,
	`directive` text,
	`count` integer NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `findings_app` ON `findings` (`app`,`kind`,`last_seen_at`);--> statement-breakpoint
CREATE TABLE `policies` (
	`app` text NOT NULL,
	`number` integer NOT NULL,
	`root` text NOT NULL,
	`source` text NOT NULL,
	`locale` text NOT NULL,
	`content` text NOT NULL,
	`categories` text NOT NULL,
	`declarations` text NOT NULL,
	`own_section` integer NOT NULL,
	`variables` text,
	`state` text NOT NULL,
	`tier` text NOT NULL,
	`compared_with` integer,
	`comparison` text NOT NULL,
	`created_at` text NOT NULL,
	`approved_at` text,
	`approved_by` text,
	`effective_at` text,
	`in_force_at` text,
	`rejected_at` text,
	`rejected_by` text,
	`superseded_at` text,
	`announced_at` text,
	PRIMARY KEY(`app`, `number`)
);
--> statement-breakpoint
CREATE INDEX `policies_state_effective` ON `policies` (`state`,`effective_at`);--> statement-breakpoint
CREATE INDEX `policies_app_state` ON `policies` (`app`,`state`);--> statement-breakpoint
ALTER TABLE `apps` ADD `gate_origin` text;--> statement-breakpoint
ALTER TABLE `apps` ADD `validity` text DEFAULT 'P1Y' NOT NULL;--> statement-breakpoint
ALTER TABLE `apps` ADD `csp_mode` text DEFAULT 'report-only' NOT NULL;--> statement-breakpoint
ALTER TABLE `apps` ADD `region_rules` text;--> statement-breakpoint
ALTER TABLE `apps` ADD `variables` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `apps` ADD `privacy_contact` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `declaration` text;