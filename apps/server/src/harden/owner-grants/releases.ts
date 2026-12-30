import { randomUUID } from "node:crypto";
import type { OwnerRelease } from "@codeden/contracts";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client";
import { ownerReleases } from "../../db/schema-harden";
import { defineTool } from "../../mcp/define";
import { asTool } from "../../mcp/tools/factory/shared";
import type { AppServices } from "../../services/container";
import { actedFor } from "./acted";
import type { Authority } from "./grants";
import { informChange } from "./inform";
import { managedProject, managedSession } from "./targets";
import { claimFields } from "./tools-changes";

/**
 * Who asked for a release. A release is an agent session's work (the project's own steps), so
 * what makes the tag can't say on whose word it was made. The manager records it when it hands
 * the work over (`release_for_owner`), and allowing a release card records it too. The page reads
 * it with `ownerReleasesOf` and `releaseAskedBy` (contracts).
 */

/** The releases managers started for the owner in a project, newest first. */
export function ownerReleasesOf(db: Db, projectId: string): OwnerRelease[] {
  return db
    .select({ release: ownerReleases.release })
    .from(ownerReleases)
    .where(eq(ownerReleases.projectId, projectId))
    .orderBy(desc(ownerReleases.at))
    .limit(200)
    .all()
    .map((r) => r.release);
}

/** Keep on whose word a release starts. */
export function recordOwnerRelease(
  s: Pick<AppServices, "store">,
  authority: Authority,
  release: Pick<OwnerRelease, "projectId" | "tag" | "releaseSessionId">,
): OwnerRelease {
  const recorded: OwnerRelease = {
    ...release,
    id: randomUUID(),
    askedBy: actedFor(authority),
    at: new Date().toISOString(),
  };
  s.store.append([
    { type: "owner.release.started", sessionId: null, payload: { release: recorded } },
  ]);
  return recorded;
}

export const releaseForOwner = defineTool({
  name: "release_for_owner",
  description:
    "Record that a release or publish starts because the owner asked, just before you hand it to the session that does it. It starts nothing itself: it checks that their words or a live grant cover releasing, and keeps them, so the Verification page says who asked for the release. Allowing a session's release card records it too.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  input: z.object({
    projectId: z.string().min(1).optional().describe("The project (a PM: leave out)"),
    tag: z.string().trim().min(1).max(200).optional().describe("The release's tag, when known"),
    sessionId: z.string().min(1).optional().describe("The agent session that does it, when known"),
    ...claimFields,
  }),
  handler: (input, ctx) =>
    asTool(() => {
      const { services } = ctx;
      const { ownerGrants } = services.orchestration;
      const manager = ownerGrants.manager(ctx);
      const projectId = managedProject(services, manager, input.projectId);
      const session = input.sessionId
        ? managedSession(services, manager, { projectId, id: input.sessionId })
        : null;
      const authority = ownerGrants.authorize(ctx, { projectId, covers: ["release"] }, input);
      const release = recordOwnerRelease(services, authority, {
        projectId,
        tag: input.tag ?? null,
        releaseSessionId: session?.id ?? null,
      });
      informChange(services.inbox, authority, {
        what: `Started a release${input.tag ? ` (${input.tag})` : ""}`,
        lines: session ? [`Session: ${session.title ?? session.purpose}`] : [],
        projectId,
      });
      return { recorded: release.id, grantId: release.askedBy.grantId };
    }),
});
