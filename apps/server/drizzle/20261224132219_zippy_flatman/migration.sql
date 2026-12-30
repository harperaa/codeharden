CREATE TABLE `factory_requests` (
	`project_id` text NOT NULL,
	`issue_number` integer NOT NULL,
	`asked_for` text NOT NULL,
	CONSTRAINT `factory_requests_pk` PRIMARY KEY(`project_id`, `issue_number`)
);
