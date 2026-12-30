/**
 * What the trial's control commands do, through the running server's own services only: `skip`
 * moves the sandbox lifecycle's clock (and the scripted provider's and the public links') ahead and
 * runs its tick, so a 5-minute idle stop shows at once; `hold` raises a security hold the way the
 * ref watch does (`RefNotices.raise`, which calls the holds' own `hold`), with a made-up ref
 * change; `status` lists the sandboxes. Never part of the product: only `server.ts` of this
 * folder uses it, and nothing under `apps/` or `packages/` imports this folder.
 */

import { fakeSandboxCloud } from "../../../apps/server/src/harden/sandboxes/drivers/fake-cloud";
import {
  hardenLifecycleOf,
  hardenSandboxesOf,
} from "../../../apps/server/src/harden/sandboxes/hooks";
import { RefNotices } from "../../../apps/server/src/harden/sandboxes/injection/ref-notices";
import type { RunningServer } from "../../../apps/server/src/server";
import type { Project } from "../../../packages/contracts/src";

/** Why a command can't be done: answered with its status. */
export class ControlError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The made-up commit a held session's fake ref change points at. */
const FAKE_SHA = "1".repeat(40);

export interface TrialControls {
  /** The lifecycle's clock, ahead of the real one by this many minutes. */
  offsetMinutes(): number;
  skip(minutes: number): Promise<{ offsetMinutes: number; stopped: string[] }>;
  hold(sessionId: string): Promise<unknown>;
  status(): Promise<unknown>;
}

export function trialControls(server: RunningServer, log: (m: string) => void): TrialControls {
  const { services } = server;
  const sandboxes = hardenSandboxesOf(services.sandboxes);
  const lifecycle = hardenLifecycleOf(services.sandboxes);
  if (!sandboxes || !lifecycle) throw new Error("the server has no cloud sandboxes lifecycle");
  let offsetMs = 0;
  const clock = () => Date.now() + offsetMs;
  lifecycle.now = clock;
  fakeSandboxCloud.now = clock;
  if (sandboxes.publicLinks) sandboxes.publicLinks.now = clock;

  const live = () => sandboxes.records().filter((r) => !!r.sandboxRef && r.state !== "deleted");
  const running = () =>
    new Set(
      [...fakeSandboxCloud.sandboxes.values()]
        .filter((b) => b.state === "running")
        .map((b) => b.name),
    );
  const project = (id: string | null | undefined): Project | undefined => {
    if (!id) return undefined;
    try {
      return services.projects.get(id);
    } catch {
      return undefined;
    }
  };

  return {
    offsetMinutes: () => offsetMs / 60_000,

    async skip(minutes) {
      if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) {
        throw new ControlError(400, "minutes must be a number from 1 to 1440");
      }
      const before = running();
      // A tick first, so every running sandbox's last activity is read at the old time.
      await lifecycle.tick();
      offsetMs += Math.round(minutes * 60_000);
      await lifecycle.tick();
      const after = running();
      const stopped = [...before].filter((name) => !after.has(name));
      log(`skipped ${minutes} min (the lifecycle's clock is ${offsetMs / 60_000} min ahead)`);
      return { offsetMinutes: offsetMs / 60_000, stopped };
    },

    async hold(sessionId) {
      const session = services.sessionRepo.find(sessionId)?.session;
      if (!session) throw new ControlError(404, `no session ${sessionId}`);
      const holds = sandboxes.holds;
      if (!holds) throw new ControlError(409, "the security holds aren't running yet");
      if (!live().some((r) => r.sessionId === sessionId)) {
        throw new ControlError(409, `session ${sessionId} doesn't run in a cloud sandbox`);
      }
      const own = project(session.projectId);
      const repo =
        own?.kind === "github" ? `${own.github.owner}/${own.github.repo}` : "acme/widgets";
      const notices = new RefNotices({
        inbox: services.inbox,
        holds,
        note: (id, message) => lifecycle.securityNote(id, message),
        now: clock,
        log,
      });
      await notices.raise(sessionId, session, own, repo, {
        reason: "refs_changed",
        check: "after",
        changes: [{ ref: "refs/tags/trial-made-up-change", before: null, after: FAKE_SHA }],
        detail: null,
      });
      log(`held session ${sessionId} with a made-up ref change (no ref really changed)`);
      return holds.get(sessionId) ?? null;
    },

    async status() {
      const boxes = fakeSandboxCloud.sandboxes;
      return {
        clockAheadMinutes: offsetMs / 60_000,
        publicPorts: fakeSandboxCloud.capabilities.publicPorts,
        sandboxes: live().map((r) => {
          const name = r.sandboxRef as string;
          return {
            sessionId: r.sessionId,
            backend: r.backend,
            sandbox: name,
            state: boxes.get(name)?.state ?? "unknown",
            ports: fakeSandboxCloud.ports.get(name) ?? [],
            held: r.sessionId ? sandboxes.holds?.refusal(r.sessionId) !== null : false,
          };
        }),
        holds: sandboxes.holds?.view(false).holds.map((h) => ({
          sessionId: h.sessionId,
          reason: h.reason,
          raisedAt: h.raisedAt,
        })),
      };
    },
  };
}
