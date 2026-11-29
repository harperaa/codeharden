import type { Session } from "@codeden/contracts";
import type { AppServices } from "../../services/container";
import { errorMessage } from "../../services/errors";
import type { HardenSandboxService } from "./wrapper";

/** A turn may be running (or about to) in these. */
const TURN = new Set<Session["status"]>(["starting", "running", "waiting"]);

export interface ContainDeps {
  sandboxes: Pick<HardenSandboxService, "publicLinks">;
  services: Pick<AppServices, "sessionRepo" | "runners">;
  log?: (message: string) => void;
}

/**
 * What a security hold stops when it is raised (F1), in the person's words: the session's running
 * turn is interrupted through its runner (`session.interrupt`, the path the Stop button takes;
 * its queued messages stay queued, and the hold keeps them there), and its public preview link is
 * closed. Everything else the agent could start is refused while the hold lasts
 * (`SecurityHolds`). A process the agent left running in the sandbox keeps running until the
 * sandbox stops (its idle stop), but nothing it asks the app for goes through. Never throws.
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
  return stopped;
}
