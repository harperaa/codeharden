import type {
  FactoryDigest,
  FactoryItem,
  FactoryLesson,
  FactoryLoop,
  FactoryTimeStep,
  StartedRepository,
  UserRequestRef,
  WorkType,
} from "@codeden/contracts";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  type SQLiteColumn,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * Factory loop projections (§10.1), written in the same transaction as their events
 * (`factory.loop.updated`, `factory.item.updated`, `factory.digest.created`,
 * `factory.lesson.updated`, `factory.request.recorded`, `factory.repository.updated`), so the loop
 * can be rebuilt from the log and resumed after a restart.
 * Mode, limits and the project kill switch live on the project row.
 */

const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

export const factoryLoops = sqliteTable("factory_loops", {
  projectId: text("project_id").primaryKey(),
  state: text("state").notNull(),
  loop: json<FactoryLoop>("loop").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * Failed work that may still hold a pull request a person decides on: its own while open, or, for a
 * rebuild without one, the one it was to replace. One condition for the queries and their partial
 * index: SQLite uses that index only for a query with these very words, so no value is bound.
 */
export const failedHoldingPr = (t: { stage: SQLiteColumn; item: SQLiteColumn }) =>
  sql`(${t.stage} = 'failed' and (json_extract(${t.item}, '$.pr.state') in ('open', 'draft') or (json_extract(${t.item}, '$.pr') is null and json_extract(${t.item}, '$.rebuiltFrom') is not null)))`;

export const factoryItems = sqliteTable(
  "factory_items",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    stage: text("stage").notNull(),
    workKey: text("work_key").notNull(),
    item: json<FactoryItem>("item").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("factory_items_project_stage").on(t.projectId, t.stage),
    index("factory_items_updated").on(t.projectId, t.updatedAt),
    // Few at any time, among all the work that ever failed.
    index("factory_items_failed_pr").on(t.projectId).where(failedHoldingPr(t)),
  ],
);

export const factoryDigests = sqliteTable(
  "factory_digests",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    day: text("day").notNull(),
    digest: json<FactoryDigest>("digest").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("factory_digests_project").on(t.projectId, t.createdAt)],
);

/**
 * Each work item's stays in its steps (`factoryTimeStep`), for the Time per step report: one row
 * per stay, opened by the `factory.item.updated` that moved the item into the step and closed
 * (`leftAt`) by the one that moved it on, in the same transaction, so it can be rebuilt from the
 * log. `step-spans.ts` writes it, and fills it from the log once on an upgrade.
 */
export const factoryItemSteps = sqliteTable(
  "factory_item_steps",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    itemId: text("item_id").notNull(),
    projectId: text("project_id").notNull(),
    /** The item's pipeline while in the step; null before it was classified. */
    type: text("type").$type<WorkType>(),
    step: text("step").$type<FactoryTimeStep>().notNull(),
    enteredAt: text("entered_at").notNull(),
    /** Null while the item is still in the step. */
    leftAt: text("left_at"),
  },
  (t) => [
    index("factory_item_steps_item").on(t.itemId, t.leftAt),
    index("factory_item_steps_project").on(t.projectId, t.leftAt),
  ],
);

/** The lessons the factory's reviewers recorded, one row per lesson (forgotten ones included). */
export const factoryLessons = sqliteTable(
  "factory_lessons",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    /** `lessonKey` of the text: a lesson recorded again updates its row. */
    key: text("key").notNull(),
    lesson: json<FactoryLesson>("lesson").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    /** Set once a person told the factory to forget it. */
    removedAt: text("removed_at"),
  },
  (t) => [
    index("factory_lessons_project_key").on(t.projectId, t.key),
    index("factory_lessons_project_seen").on(t.projectId, t.lastSeenAt),
  ],
);

/**
 * The user's message in the orchestrator's chat an issue was filed for (`FactoryRequest`), one row
 * per issue where that is known. By issue rather than on the work item: it is recorded when the
 * PM files the issue, which may be before or after intake takes the issue in.
 */
export const factoryRequests = sqliteTable(
  "factory_requests",
  {
    projectId: text("project_id").notNull(),
    issueNumber: integer("issue_number").notNull(),
    askedFor: json<UserRequestRef>("asked_for").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.issueNumber] })],
);

/**
 * The GitHub repository CodeDen is making, or made, for a project while it is set up
 * (`StartedRepository`): the last one, so that a try that was cut off is finished on it.
 */
export const factoryRepositories = sqliteTable("factory_repositories", {
  projectId: text("project_id").primaryKey(),
  repository: json<StartedRepository>("repository").notNull(),
});

/**
 * Providers new factory work skips after a factory session failed because of them (§10.1,
 * Provider availability), kept across restarts. Operational state like `github_sync_state`,
 * written directly rather than through events.
 */
export const providerBackoffs = sqliteTable("provider_backoffs", {
  provider: text("provider").primaryKey(),
  /** Why, as a phrase after the provider's name: "not signed in", "at its usage limit". */
  reason: text("reason").notNull(),
  /** A sign-in failure: skipped until the login changes, not for a fixed time. */
  signin: integer("signin", { mode: "boolean" }).notNull().default(false),
  /** Until when; for a sign-in failure, the safety re-try. */
  until: text("until").notNull(),
  /** For a sign-in failure: the login detection reported when it failed (null: not yet seen). */
  login: text("login"),
  failedAt: text("failed_at").notNull(),
});
