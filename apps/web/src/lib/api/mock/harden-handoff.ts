import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChanges,
  type HardenHandoffLink,
  type HardenHandoffOptions,
  type HardenHandoffTarget,
} from "@codeden/contracts";
import type { HardenSandboxesApi } from "../harden-sandboxes-api";
import { ApiRequestError } from "../http";

/** The mock's uncommitted paths: an edit, a new file, and a `.env` left out by default. */
const LISTING: HardenHandoffChanges = {
  files: [
    {
      path: "src/checkout.test.ts",
      from: null,
      kind: "modified",
      form: "file",
      credential: false,
      oddName: false,
    },
    {
      path: "src/fixtures/cart.json",
      from: null,
      kind: "untracked",
      form: "file",
      credential: false,
      oddName: false,
    },
    { path: ".env", from: null, kind: "untracked", form: "file", credential: true, oddName: false },
  ],
  truncated: false,
  fingerprint: "c".repeat(64),
  woke: false,
};

/**
 * The mock client's "Continue on …" (C10): the sandboxed session may continue on this computer,
 * any other on the scripted sandboxes; Docker is listed off. Its first listing shows three
 * uncommitted paths (a `.env` among them, left out unless ticked), and the sandboxed session's
 * sandbox is stopped, so listing says it was started; a handoff makes the session read-only with
 * a link to the new one (which the mock doesn't start: the link is to the session itself).
 */
export function mockHandoffApi(
  sandboxed: (sessionId: string) => boolean,
): Pick<HardenSandboxesApi, "handoffOptions" | "handoffChanges" | "startHandoff"> {
  const continued = new Map<string, HardenHandoffLink>();
  const committed = new Set<string>();
  const woken = new Set<string>();
  const targets = (sessionId: string): HardenHandoffTarget[] => [
    sandboxed(sessionId)
      ? { backend: "local", label: "This computer", available: true, reason: null }
      : { backend: "fake-sandbox", label: "Scripted sandboxes", available: true, reason: null },
    { backend: "docker", label: "Docker", available: false, reason: "Docker isn't running" },
  ];
  const options = (sessionId: string): HardenHandoffOptions => {
    const done = continued.get(sessionId) ?? null;
    const inSandbox = sandboxed(sessionId);
    return {
      sessionId,
      blocked: done ? HARDEN_HANDOFF_TEXT.done : null,
      turnRunning: false,
      inFlight: false,
      branch: "codeden/fix-checkout-test",
      from: inSandbox
        ? { backend: "fake-sandbox", label: "Scripted sandboxes", stopped: !woken.has(sessionId) }
        : { backend: "local", label: "This computer", stopped: false },
      targets: done ? [] : targets(sessionId),
      continuedAs: done,
      continuedFrom: null,
    };
  };
  return {
    handoffOptions: async (sessionId) => options(sessionId),
    handoffChanges: async (sessionId) => {
      const woke = sandboxed(sessionId) && !woken.has(sessionId);
      woken.add(sessionId);
      return committed.has(sessionId)
        ? { ...LISTING, files: [], fingerprint: "d".repeat(64), woke }
        : { ...LISTING, woke };
    },
    startHandoff: async (sessionId, req) => {
      if (!committed.has(sessionId) && req.uncommitted !== "commit") {
        throw new ApiRequestError(
          409,
          "uncommitted_changes",
          "3 uncommitted change(s): choose which go into a wip: commit, or cancel.",
        );
      }
      const paths = req.paths ?? [];
      const ticked = new Set(req.includeCredentials ?? []);
      const unticked = LISTING.files.find(
        (f) => f.credential && paths.includes(f.path) && !ticked.has(f.path),
      );
      if (unticked) {
        throw new ApiRequestError(
          400,
          "credential_unconfirmed",
          `${unticked.path} looks like a credential file: it is committed only when ticked on its own`,
        );
      }
      const leftOut = committed.has(sessionId)
        ? 0
        : LISTING.files.filter((f) => !paths.includes(f.path)).length;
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
        wipCommitted: paths.length > 0,
        leftOut,
      };
    },
  };
}
