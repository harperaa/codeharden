CREATE TABLE `harden_owner_grants` (
	`id` text PRIMARY KEY,
	`grant` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`ended_at` text
);
--> statement-breakpoint
CREATE TABLE `harden_owner_releases` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`at` text NOT NULL,
	`release` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `harden_owner_grants_live` ON `harden_owner_grants` (`ended_at`,`expires_at`);--> statement-breakpoint
CREATE INDEX `harden_owner_releases_project` ON `harden_owner_releases` (`project_id`,`at`);