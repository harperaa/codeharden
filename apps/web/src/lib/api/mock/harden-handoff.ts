import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffLink,
  type HardenHandoffOptions,
  type HardenHandoffTarget,
} from "@codeden/contracts";
import type { HardenSandboxesApi } from "../harden-sandboxes-api";
import { ApiRequestError } from "../http";

/**
 * The mock client's "Continue on …" (C10): the sandboxed session may continue on this computer,
 * any other on the scripted sandboxes; Docker is listed off. Its first try reports two
 * uncommitted changes, so the dialog's question shows; a handoff makes the session read-only
 * with a link to the new one (which the mock doesn't start: the link is to the session itself).
 */
export function mockHandoffApi(
  sandboxed: (sessionId: string) => boolean,
): Pick<HardenSandboxesApi, "handoffOptions" | "startHandoff"> {
  const continued = new Map<string, HardenHandoffLink>();
  const committed = new Set<string>();
  const targets = (sessionId: string): HardenHandoffTarget[] => [
    sandboxed(sessionId)
      ? { backend: "local", label: "This computer", available: true, reason: null }
      : { backend: "fake-sandbox", label: "Scripted sandboxes", available: true, reason: null },
    { backend: "docker", label: "Docker", available: false, reason: "Docker isn't running" },
  ];
  const options = (sessionId: string): HardenHandoffOptions => {
    const done = continued.get(sessionId) ?? null;
    return {
      sessionId,
      blocked: done ? HARDEN_HANDOFF_TEXT.done : null,
      turnRunning: false,
      inFlight: false,
      branch: "codeden/fix-checkout-test",
      targets: done ? [] : targets(sessionId),
      continuedAs: done,
      continuedFrom: null,
    };
  };
  return {
    handoffOptions: async (sessionId) => options(sessionId),
    startHandoff: async (sessionId, req) => {
      if (req.uncommitted !== "commit" && !committed.has(sessionId)) {
        throw new ApiRequestError(
          409,
          "uncommitted_changes",
          "2 uncommitted change(s): commit them as a wip: commit, or cancel.",
        );
      }
      committed.add(sessionId);
      const target = targets(sessionId).find((t) => t.backend === req.to);
      const link: HardenHandoffLink = {
        sessionId,
        title: `Fix the flaky checkout test (on ${target?.label ?? req.to})`,
        backend: req.to,
        label: target?.label ?? req.to,
        at: new Date().toISOString(),
      };
      continued.set(sessionId, link);
      return {
        status: "started",
        from: sessionId,
        to: link,
        branch: "codeden/fix-checkout-test",
        commit: "0a1b2c3d",
        wipCommitted: req.uncommitted === "commit",
      };
    },
  };
}
