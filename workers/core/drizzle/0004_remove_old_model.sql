DROP TABLE `grants`;--> statement-breakpoint
DROP TABLE `manifests`;--> statement-breakpoint
DROP TABLE `policy_versions`;--> statement-breakpoint
DROP TABLE `purpose_settings`;--> statement-breakpoint
DROP TABLE `purposes`;--> statement-breakpoint
DROP TABLE `section_placements`;--> statement-breakpoint
DROP TABLE `sections`;--> statement-breakpoint
ALTER TABLE `apps` DROP COLUMN `ci_trust`;--> statement-breakpoint
ALTER TABLE `events` DROP COLUMN `purpose`;--> statement-breakpoint
ALTER TABLE `events` DROP COLUMN `document`;--> statement-breakpoint
ALTER TABLE `requests` DROP COLUMN `purpose`;