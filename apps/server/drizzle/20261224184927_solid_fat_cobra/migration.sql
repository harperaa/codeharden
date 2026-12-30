ALTER TABLE `usage_ledger` ADD `uncosted` text;--> statement-breakpoint
CREATE INDEX `usage_ledger_updated` ON `usage_ledger` (`updated_at`,`ts`);