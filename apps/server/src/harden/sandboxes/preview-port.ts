import { type DevPreviewSandbox, isCloudBackendId } from "@codeden/contracts";
import type { SandboxPreviewPort } from "../../services/dev-preview/sandbox-port";
import { isRemoteRunner, type RunnerRouter } from "../../services/runner-port";
import type { SessionRepo } from "../../services/sessions/repo";
import { hardenBackendLabel, hardenSandboxesOf, hardenWake } from "./hooks";

/**
 * The dev preview's way into the app's sandboxes (C5, `docs/dev-preview.md` "In a sandbox"):
 * a session runs in one when its runner record is a sandbox this server made (Docker or a cloud
 * backend, with a sandbox name and no home on this computer), never by what its runner says of
 * itself. Its preview's commands go to the runner the session is routed to, and a stopped cloud
 * sandbox is woken before a preview starts in it.
 */
export function hardenPreviewPort(deps: {
  /** The runner hub: it routes sessions, and it is the key the fork's sandboxes are found by. */
  runners: Pick<RunnerRouter, "forSession">;
  sessions: Pick<SessionRepo, "find">;
}): SandboxPreviewPort {
  // The place's name as the session's header shows it (`session-place.ts`).
  const label = (backend: string): string =>
    backend === "docker"
      ? "Docker"
      : (hardenBackendLabel(deps.runners, backend) ?? "Cloud sandbox");
  return {
    of(sessionId): DevPreviewSandbox | null {
      const session = deps.sessions.find(sessionId)?.session;
      const sandboxes = hardenSandboxesOf(deps.runners);
      if (!session?.runnerId || !sandboxes) return null;
      if (!isRemoteRunner(deps.runners.forSession(sessionId))) return null;
      const record = sandboxes.runnerRecord(session.runnerId);
      if (!record || record.home || !record.sandboxRef || record.state === "deleted") return null;
      if (record.sessionId !== sessionId) return null;
      if (record.backend !== "docker" && !isCloudBackendId(record.backend)) return null;
      return { label: label(record.backend) };
    },
    runner: (sessionId) => deps.runners.forSession(sessionId),
    // A preview's start is new paid work: refused at the spending cap, like a turn, and for a
    // session held by a security notice (F1), whether its sandbox runs or not.
    wake: (sessionId) => {
      hardenSandboxesOf(deps.runners)?.holds?.assertNotHeld(sessionId);
      return hardenWake(deps.runners, sessionId, "turn");
    },
    // Its public link ends with it (C9).
    ended: (sessionId) => hardenSandboxesOf(deps.runners)?.publicLinks?.ended(sessionId),
    // The gate's report of use counts only while the server has a link open itself (I-D).
    linked: (sessionId) => hardenSandboxesOf(deps.runners)?.publicLinks?.has(sessionId) ?? false,
  };
}
