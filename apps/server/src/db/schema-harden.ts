import type { OwnerGrant } from "@codeden/contracts";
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
