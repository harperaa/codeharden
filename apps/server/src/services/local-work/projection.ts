import type { EventOf } from "@codeden/contracts";
import { localChanges, localCheckRuns, localComments } from "../../db/schema";
import type { Tx } from "../../events/projection-db";

type LocalWorkEvent = EventOf<
  "local.change.saved" | "local.comment.added" | "local.checks.finished"
>;

/** Project what local work keeps besides its `issue.*` and `pr.*` rows, in the append transaction. */
export function applyLocalWorkProjection(tx: Tx, e: LocalWorkEvent): void {
  switch (e.type) {
    case "local.change.saved": {
      const { change } = e.payload;
      const { projectId, number } = change;
      tx.insert(localChanges)
        .values({ projectId, number, change })
        .onConflictDoUpdate({
          target: [localChanges.projectId, localChanges.number],
          set: { change },
        })
        .run();
      return;
    }
    case "local.comment.added": {
      const { comment } = e.payload;
      const { projectId, id, number } = comment;
      tx.insert(localComments)
        .values({ projectId, id, number, comment })
        .onConflictDoNothing()
        .run();
      return;
    }
    case "local.checks.finished": {
      const { run } = e.payload;
      const { projectId, tree } = run;
      tx.insert(localCheckRuns)
        .values({ projectId, tree, run })
        .onConflictDoUpdate({
          target: [localCheckRuns.projectId, localCheckRuns.tree],
          set: { run },
        })
        .run();
    }
  }
}
