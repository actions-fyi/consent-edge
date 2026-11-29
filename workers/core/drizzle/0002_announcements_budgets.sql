CREATE TABLE `write_budgets` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `write_budgets_expires` ON `write_budgets` (`expires_at`);--> statement-breakpoint
ALTER TABLE `policy_versions` ADD `announced_at` text;--> statement-breakpoint
UPDATE `policy_versions` SET `announced_at` = `published_at` WHERE `state` = 'published' AND `announced_at` IS NULL;
