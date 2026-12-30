import type { FactoryItem, SessionStatus, UserRequestRef } from "@codeden/contracts";
import { and, asc, eq, gt, gte, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import {
  factoryItemSteps,
  factoryItems,
  factoryRequests,
  failedHoldingPr,
  githubIssues,
  inboxItems,
  sessions,
} from "../../db/schema";
import { issueHeld } from "../factory/hold";
import { pendingCiRecheck } from "../factory/legacy-ci";
import type { StepSpan } from "../factory/step-times";
import { ACTIVE_STAGES, WAITING_STAGES, withItemDefaults } from "../factory/store";

/**
 * The reads behind the Den (`den-service.ts`): the work of one project at a time, then what
 * belongs to all of it at once, so the number of queries follows the projects and never the work.
 */

/** Ids per query, so no query has too many parameters. */
const ID_CHUNK = 500;

function inChunks<T, R>(ids: readonly T[], read: (chunk: T[]) => R[]): R[] {
  const out: R[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) out.push(...read(ids.slice(i, i + ID_CHUNK)));
  return out;
}

/**
 * The project's work the Den may show: everything in flight or waiting on a person, however old,
 * and whatever changed since `dayStart` or failed since `failedSince` (finishing or failing is a
 * change to an item). Not capped, like the Factory view's own list of these. Each part has an
 * index of its own, so the read follows today's work and not the project's history: SQLite would
 * go through all of it for one condition that joins them.
 */
export function readItems(
  db: Db,
  projectId: string,
  window: { dayStart: string; failedSince: string },
): FactoryItem[] {
  const { dayStart, failedSince } = window;
  // `failedSince`, but for the last hour of a day that is 25 hours long.
  const [earliest = dayStart] = [dayStart, failedSince].sort();
  const ids = (condition: SQL | undefined) =>
    db.select({ id: factoryItems.id }).from(factoryItems).where(condition);
  const mine = eq(factoryItems.projectId, projectId);
  const open = ids(
    and(mine, inArray(factoryItems.stage, [...WAITING_STAGES, ...ACTIVE_STAGES, "escalated"])),
  );
  const changed = ids(
    and(
      mine,
      gte(factoryItems.updatedAt, earliest),
      or(
        gte(factoryItems.updatedAt, dayStart),
        and(
          eq(factoryItems.stage, "failed"),
          sql`json_extract(${factoryItems.item}, '$.finishedAt') >= ${failedSince}`,
        ),
      ),
    ),
  );
  // Its index is named, or SQLite takes the one by stage and reads every failure there ever was.
  const holding = db.all<{ id: string }>(
    sql`select ${factoryItems.id} from ${factoryItems} indexed by factory_items_failed_pr where ${mine} and ${failedHoldingPr(factoryItems)}`,
  );
  const held = ids(
    inArray(
      factoryItems.id,
      holding.map((r) => r.id),
    ),
  );
  return db
    .select({ item: factoryItems.item })
    .from(factoryItems)
    .where(inArray(factoryItems.id, open.union(changed).union(held)))
    .orderBy(asc(factoryItems.createdAt), asc(factoryItems.id))
    .all()
    .map((r) => pendingCiRecheck(withItemDefaults(r.item)));
}

/** The numbers of the project's issues, of those given, that are held out of the loop. */
export function readHeld(db: Db, projectId: string, issues: readonly number[]): Set<number> {
  const rows = inChunks(issues, (chunk) =>
    db
      .select({
        number: githubIssues.number,
        state: githubIssues.state,
        labels: githubIssues.labels,
      })
      .from(githubIssues)
      .where(and(eq(githubIssues.projectId, projectId), inArray(githubIssues.number, chunk)))
      .all(),
  );
  return new Set(rows.filter(issueHeld).map((r) => r.number));
}

/** The status of each of these sessions that exists. */
export function readStatuses(db: Db, ids: readonly string[]): Map<string, SessionStatus> {
  const rows = inChunks(ids, (chunk) =>
    db
      .select({ id: sessions.id, status: sessions.status })
      .from(sessions)
      .where(inArray(sessions.id, chunk))
      .all(),
  );
  return new Map(rows.map((r) => [r.id, r.status as SessionStatus]));
}

/**
 * Those of these sessions that wait on a person: a question or an approval of theirs is open in
 * the inbox. A question can outlive the turn it was asked in, when its session is idle again.
 */
export function readAsking(db: Db, ids: readonly string[]): Set<string> {
  const rows = inChunks(ids, (chunk) =>
    db
      .select({ id: inboxItems.sessionId })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.status, "open"),
          inArray(inboxItems.kind, ["question", "approval"]),
          inArray(inboxItems.sessionId, chunk),
        ),
      )
      .all(),
  );
  return new Set(rows.flatMap((r) => r.id ?? []));
}

/** The stays of each of these items that reach into today, oldest first. */
export function readStays(
  db: Db,
  itemIds: readonly string[],
  dayStart: string,
): Map<string, StepSpan[]> {
  const out = new Map<string, StepSpan[]>();
  const rows = inChunks(itemIds, (chunk) =>
    db
      .select({
        itemId: factoryItemSteps.itemId,
        type: factoryItemSteps.type,
        step: factoryItemSteps.step,
        enteredAt: factoryItemSteps.enteredAt,
        leftAt: factoryItemSteps.leftAt,
      })
      .from(factoryItemSteps)
      .where(
        and(
          inArray(factoryItemSteps.itemId, chunk),
          or(isNull(factoryItemSteps.leftAt), gt(factoryItemSteps.leftAt, dayStart)),
        ),
      )
      .orderBy(asc(factoryItemSteps.id))
      .all(),
  );
  for (const row of rows) {
    const list = out.get(row.itemId);
    if (list) list.push(row);
    else out.set(row.itemId, [row]);
  }
  return out;
}

/**
 * The user's message in the orchestrator's chat each of these issues of the project was filed for,
 * where that is known (`UserRequests`), by number.
 */
export function readRequests(
  db: Db,
  projectId: string,
  issues: readonly number[],
): Map<number, UserRequestRef> {
  const rows = inChunks(issues, (chunk) =>
    db
      .select()
      .from(factoryRequests)
      .where(
        and(eq(factoryRequests.projectId, projectId), inArray(factoryRequests.issueNumber, chunk)),
      )
      .all(),
  );
  return new Map(rows.map((r) => [r.issueNumber, r.askedFor]));
}
