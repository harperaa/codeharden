import type { OwnerGrant, OwnerRelease } from "@codeden/contracts";
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CodeHarden's own projections, apart from upstream's tables. Owner grants are written in the
 * same transaction as their events (`owner.grant.created`, `owner.grant.ended`).
 */
export const ownerGrants = sqliteTable(
  "harden_owner_grants",
  {
    id: text("id").primaryKey(),
    grant: text("grant", { mode: "json" }).$type<OwnerGrant>().notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    endedAt: text("ended_at"),
  },
  (t) => [index("harden_owner_grants_live").on(t.endedAt, t.expiresAt)],
);

/** Releases a manager started because the owner asked (`owner.release.started`). */
export const ownerReleases = sqliteTable(
  "harden_owner_releases",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    at: text("at").notNull(),
    release: text("release", { mode: "json" }).$type<OwnerRelease>().notNull(),
  },
  (t) => [index("harden_owner_releases_project").on(t.projectId, t.at)],
);
