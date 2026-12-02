import { Project } from "@codeden/contracts";
import { and, desc, inArray, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";

/**
 * The project as the app had it recorded at `at` (an ISO time): the newest `project.created` or
 * `project.updated` event for it at or before then, from the event log. Null when there is none.
 * Prod preview compares the repository recorded when a session was made with the one recorded
 * now: the record follows the project folder's `origin` when the app checks the project again.
 */
export function projectRecordAt(db: Db, projectId: string, at: string): Project | null {
  const row = db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        inArray(events.type, ["project.created", "project.updated"]),
        lte(events.ts, at),
        sql`json_extract(${events.payload}, '$.project.id') = ${projectId}`,
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1)
    .get();
  const parsed = Project.safeParse((row?.payload as { project?: unknown } | undefined)?.project);
  return parsed.success ? parsed.data : null;
}
