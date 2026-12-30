CREATE TABLE `tutorials` (
	`id` text PRIMARY KEY,
	`created_at` text NOT NULL,
	`tutorial` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tutorials_created_idx` ON `tutorials` (`created_at`);