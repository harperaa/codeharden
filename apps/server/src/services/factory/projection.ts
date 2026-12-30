import type { EventOf } from "@codeden/contracts";
import {
  factoryDigests,
  factoryItems,
  factoryLessons,
  factoryLoops,
  factoryRepositories,
  factoryRequests,
} from "../../db/schema-factory";
import type { Tx } from "../../events/projection-db";
import { applyStepSpan } from "./step-spans";

type FactoryEvent = EventOf<
  | "factory.loop.updated"
  | "factory.item.updated"
  | "factory.digest.created"
  | "factory.lesson.updated"
  | "factory.request.recorded"
  | "factory.repository.updated"
>;

/** Project factory events (§10.1) inside the append transaction, so they can be rebuilt. */
export function applyFactoryProjection(tx: Tx, e: FactoryEvent): void {
  switch (e.type) {
    case "factory.loop.updated": {
      const { loop } = e.payload;
      const row = { projectId: loop.projectId, state: loop.state, loop, updatedAt: loop.updatedAt };
      tx.insert(factoryLoops)
        .values(row)
        .onConflictDoUpdate({ target: factoryLoops.projectId, set: row })
        .run();
      return;
    }
    case "factory.item.updated": {
      const { item } = e.payload;
      const row = {
        id: item.id,
        projectId: item.projectId,
        stage: item.stage,
        workKey: item.workKey,
        item,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };
      tx.insert(factoryItems)
        .values(row)
        .onConflictDoUpdate({ target: factoryItems.id, set: row })
        .run();
      applyStepSpan(tx, item, e.ts);
      return;
    }
    case "factory.digest.created": {
      const { digest } = e.payload;
      tx.insert(factoryDigests)
        .values({
          id: digest.id,
          projectId: digest.projectId,
          day: digest.day,
          digest,
          createdAt: digest.createdAt,
        })
        .onConflictDoNothing()
        .run();
      return;
    }
    case "factory.lesson.updated": {
      const { lesson } = e.payload;
      const row = {
        id: lesson.id,
        projectId: lesson.projectId,
        key: lesson.key,
        lesson,
        lastSeenAt: lesson.lastSeenAt,
        removedAt: lesson.removedAt,
      };
      tx.insert(factoryLessons)
        .values(row)
        .onConflictDoUpdate({ target: factoryLessons.id, set: row })
        .run();
      return;
    }
    case "factory.request.recorded": {
      const { projectId, issueNumber, askedFor } = e.payload.request;
      const row = { projectId, issueNumber, askedFor };
      tx.insert(factoryRequests)
        .values(row)
        .onConflictDoUpdate({
          target: [factoryRequests.projectId, factoryRequests.issueNumber],
          set: row,
        })
        .run();
      return;
    }
    case "factory.repository.updated": {
      const { repository } = e.payload;
      const row = { projectId: repository.projectId, repository };
      tx.insert(factoryRepositories)
        .values(row)
        .onConflictDoUpdate({ target: factoryRepositories.projectId, set: row })
        .run();
      return;
    }
  }
}
