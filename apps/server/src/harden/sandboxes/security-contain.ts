import type { Session } from "@codeden/contracts";
import type { AppServices } from "../../services/container";
import { errorMessage } from "../../services/errors";
import type { HardenSandboxService } from "./wrapper";

/** A turn may be running (or about to) in these. */
const TURN = new Set<Session["status"]>(["starting", "running", "waiting"]);

export interface ContainDeps {
  sandboxes: Pick<HardenSandboxService, "publicLinks">;
  services: Pick<AppServices, "sessionRepo" | "runners">;
  /**
   * Stop the session's cloud sandbox, keeping its disk (`SandboxLifecycle.stopHeld`): true when
   * it was (or already was) stopped, false when the session isn't in one. Throws when it fails.
   */
  stopSandbox?: (sessionId: string) => Promise<boolean>;
  log?: (message: string) => void;
}

/**
 * What a security hold stops when it is raised (F1, N3), in the person's words: the session's
 * running turn is interrupted through its runner (`session.interrupt`, the path the Stop button
 * takes; its queued messages stay queued, and the hold keeps them there), its public preview
 * link is closed, and its cloud sandbox is stopped by the server (disk kept), which doesn't rely
 * on the untrusted runner and ends what the agent left running there. The sandbox stays stopped
 * while the hold lasts: nothing wakes it, and the minute tick stops it again if this stop
 * failed. Everything else the agent could start is refused (`SecurityHolds`). Never throws.
 */
export async function containHeldSession(deps: ContainDeps, sessionId: string): Promise<string[]> {
  const stopped: string[] = [];
  const session = deps.services.sessionRepo.find(sessionId)?.session;
  if (session && TURN.has(session.status)) {
    try {
      await deps.services.runners
        .forSession(sessionId)
        .request({ name: "session.interrupt", sessionId }, 30_000);
      stopped.push("its running turn was interrupted");
    } catch (error) {
      deps.log?.(`sandboxes: interrupting ${sessionId}'s turn: ${errorMessage(error)}`);
      stopped.push(
        "its running turn couldn't be interrupted (stop it from the session); nothing it asks for goes through",
      );
    }
  }
  const links = deps.sandboxes.publicLinks;
  if (links?.has(sessionId)) {
    try {
      await links.revoke(sessionId, false);
      stopped.push("its public preview link was closed");
    } catch (error) {
      deps.log?.(`sandboxes: closing ${sessionId}'s public link: ${errorMessage(error)}`);
      stopped.push("its public preview link couldn't be closed, so its sandbox is being stopped");
    }
  }
  if (deps.stopSandbox) {
    try {
      if (await deps.stopSandbox(sessionId)) {
        stopped.push("its sandbox was stopped (its disk is kept) and stays stopped while held");
      }
    } catch (error) {
      deps.log?.(`sandboxes: stopping ${sessionId}'s sandbox: ${errorMessage(error)}`);
      stopped.push("its sandbox couldn't be stopped yet; it is tried again every minute");
    }
  }
  return stopped;
}
