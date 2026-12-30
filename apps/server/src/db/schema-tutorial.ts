import type { Tutorial } from "@codeden/contracts";
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * The factory tutorial (§13), projected from `tutorial.updated` in the event's transaction, so it
 * goes on where it was after a restart and on another device. One row per time it was offered.
 */
export const tutorials = sqliteTable(
  "tutorials",
  {
    id: text("id").primaryKey(),
    createdAt: text("created_at").notNull(),
    tutorial: text("tutorial", { mode: "json" }).$type<Tutorial>().notNull(),
  },
  (t) => [index("tutorials_created_idx").on(t.createdAt)],
);
