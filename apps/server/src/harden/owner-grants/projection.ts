import type { EventOf } from "@codeden/contracts";
import { eq, inArray } from "drizzle-orm";
import { ownerGrants, ownerReleases } from "../../db/schema-harden";
import type { Tx } from "../../events/projection-db";

/** The same for a release a manager started for the owner (`releases.ts`). */
export function applyOwnerReleaseProjection(tx: Tx, e: EventOf<"owner.release.started">): void {
  const { release } = e.payload;
  const { id, projectId, at } = release;
  tx.insert(ownerReleases).values({ id, projectId, at, release }).onConflictDoNothing().run();
}

/** Project owner grants inside the append transaction, so they can be rebuilt from the log. */
export function applyOwnerGrantProjection(
  tx: Tx,
  e: EventOf<"owner.grant.created" | "owner.grant.ended">,
): void {
  if (e.type === "owner.grant.created") {
    const { grant } = e.payload;
    const { id, createdAt, expiresAt, endedAt } = grant;
    // An id is used once: a second event for it never brings an ended grant back.
    tx.insert(ownerGrants)
      .values({ id, grant, createdAt, expiresAt, endedAt })
      .onConflictDoNothing()
      .run();
    return;
  }
  const { grantIds, endedAt, endedBy } = e.payload;
  for (const row of tx.select().from(ownerGrants).where(inArray(ownerGrants.id, grantIds)).all()) {
    if (row.endedAt) continue;
    tx.update(ownerGrants)
      .set({ endedAt, grant: { ...row.grant, endedAt, endedBy } })
      .where(eq(ownerGrants.id, row.id))
      .run();
  }
}
