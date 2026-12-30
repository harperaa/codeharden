CREATE TABLE `local_changes` (
	`project_id` text NOT NULL,
	`number` integer NOT NULL,
	`change` text NOT NULL,
	CONSTRAINT `local_changes_pk` PRIMARY KEY(`project_id`, `number`)
);
--> statement-breakpoint
CREATE TABLE `local_check_runs` (
	`project_id` text NOT NULL,
	`tree` text NOT NULL,
	`run` text NOT NULL,
	CONSTRAINT `local_check_runs_pk` PRIMARY KEY(`project_id`, `tree`)
);
--> statement-breakpoint
CREATE TABLE `local_comments` (
	`project_id` text NOT NULL,
	`id` integer NOT NULL,
	`number` integer NOT NULL,
	`comment` text NOT NULL,
	CONSTRAINT `local_comments_pk` PRIMARY KEY(`project_id`, `id`)
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `pending_github` text;--> statement-breakpoint
CREATE INDEX `local_comments_number` ON `local_comments` (`project_id`,`number`);