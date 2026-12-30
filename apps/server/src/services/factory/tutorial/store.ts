import { type EventOf, Tutorial } from "@codeden/contracts";
import { desc } from "drizzle-orm";
import type { Db } from "../../../db/client";
import { tutorials } from "../../../db/schema-tutorial";
import type { Tx } from "../../../events/projection-db";
import type { EventStore } from "../../../events/store";

/** Project the tutorial (§13) inside the append transaction, so it can be rebuilt from the log. */
export function applyTutorialProjection(tx: Tx, e: EventOf<"tutorial.updated">): void {
  const { tutorial } = e.payload;
  const row = { id: tutorial.id, createdAt: tutorial.createdAt, tutorial };
  tx.insert(tutorials).values(row).onConflictDoUpdate({ target: tutorials.id, set: row }).run();
}

/** Reads the tutorial from its projection and writes it as events. */
export class TutorialStore {
  constructor(
    private readonly db: Db,
    private readonly events: EventStore,
  ) {}

  /** The last one offered, whatever became of it; null when there never was one. */
  latest(): Tutorial | null {
    const row = this.db.select().from(tutorials).orderBy(desc(tutorials.createdAt)).limit(1).get();
    // Parsed, so one that was saved by an earlier version has what was added since.
    return row ? Tutorial.parse(row.tutorial) : null;
  }

  save(tutorial: Tutorial, now: Date): Tutorial {
    const next = { ...tutorial, updatedAt: now.toISOString() };
    this.events.append([
      { type: "tutorial.updated", sessionId: null, payload: { tutorial: next } },
    ]);
    return next;
  }
}
