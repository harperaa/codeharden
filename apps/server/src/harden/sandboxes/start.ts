import {
  HARDEN_PLACEMENT_LOCKED_REASON,
  type Project,
  type StartSessionRequest,
} from "@codeden/contracts";
import { badRequest } from "../../services/errors";
import { takeContinuation } from "./handoff/start-new";
import { HardenPlacementsView } from "./placements";
import { HardenSessionPlaces, type HardenStartPlacement } from "./session-place";
import { HardenSandboxService } from "./wrapper";

/**
 * The fork's step in upstream's `SessionService.start` (one call site, design §8.1): check the
 * start's `hardenPlacement` and give back the project as the new session sees it, and a `keep`
 * to call once the session exists. A server without the fork's sandboxes (tests that pass none)
 * runs a session only where its project says.
 */
export async function hardenStartPlacement(
  sandboxes: unknown,
  req: StartSessionRequest,
  project: Project | null,
): Promise<HardenStartPlacement> {
  if (sandboxes instanceof HardenSandboxService) {
    const placed = await new HardenSessionPlaces(
      sandboxes,
      new HardenPlacementsView(sandboxes),
    ).start(req, project);
    // A handoff's start (C10): its book learns the new session's id as soon as it exists.
    const created = takeContinuation(req);
    if (!created) return placed;
    return {
      ...placed,
      keep: (sessionId) => {
        created(sessionId);
        placed.keep(sessionId);
      },
    };
  }
  if (req.hardenPlacement === undefined) {
    return Promise.resolve({ project, queued: false, keep: () => undefined });
  }
  // A project from before `execution` existed runs on this computer, as upstream reads it.
  const own = req.role === "agent" ? (project?.execution?.backend ?? "local") : "local";
  if (req.hardenPlacement !== own) {
    const locked = req.role !== "agent";
    throw badRequest(
      locked
        ? HARDEN_PLACEMENT_LOCKED_REASON
        : `New sessions can't run on ${req.hardenPlacement} here`,
      locked ? "placement_locked" : "unknown_backend",
    );
  }
  return Promise.resolve({ project, queued: false, keep: () => undefined });
}
