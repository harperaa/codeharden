import type { BrowserServerMessage } from "@codeden/contracts";
import type { WSEvents } from "hono/ws";
import { hardenLifecycleOf } from "./hooks";

/**
 * A browser panel's socket (`/ws/browser`, one call site in `realtime/browser-routes.ts`) for a
 * session whose cloud sandbox the lifecycle stopped, or keeps stopped: the panel is told why
 * (`stoppedReason`, the text the panel routes give with 409 `sandbox_stopped`) instead of the
 * runner's connection error, and no viewer starts (it would not wake the sandbox either). Every
 * other session gets the bridge's own viewer, untouched.
 */
export function hardenBrowserViewer(
  services: object,
  sessionId: string,
  viewer: () => WSEvents,
): WSEvents {
  const sandboxes = (services as { sandboxes?: unknown }).sandboxes;
  const reason = hardenLifecycleOf(sandboxes)?.stoppedReason(sessionId) ?? null;
  if (!reason) return viewer();
  const message: BrowserServerMessage = { type: "error", code: "sandbox_stopped", message: reason };
  return {
    onOpen: (_event, ws) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(message));
    },
  };
}
