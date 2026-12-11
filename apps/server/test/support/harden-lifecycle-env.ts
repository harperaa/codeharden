import {
  type CloudBackendSettings,
  defaultCloudBackendSettings,
  type Item,
  SendMessageRequest,
  StartSessionRequest,
  type StartSessionRequestInit,
} from "@codeden/contracts";
import { fakeSandboxCloud } from "../../src/harden/sandboxes/drivers/fake";
import { hardenLifecycleOf } from "../../src/harden/sandboxes/hooks";
import type { SandboxLifecycle } from "../../src/harden/sandboxes/lifecycle";
import { HARDEN_SANDBOX_NOTICE } from "../../src/harden/sandboxes/notes";
import type { HardenSandboxService } from "../../src/harden/sandboxes/wrapper";
import { createSandboxesEnv, FAKE, type SandboxesEnv } from "./harden-sandboxes-env";
import { waitUntil } from "./harness";

/**
 * The Sandboxes env with its lifecycle on a test clock (cloud sandboxes phase C4): the server's
 * timers never tick (`manual`), and `advance` moves the lifecycle's and the scripted provider's
 * clocks together, so a test moves time by minutes or hours without a real wait.
 */
export interface LifecycleEnv extends SandboxesEnv {
  sandboxes: HardenSandboxService;
  lifecycle: SandboxLifecycle;
  now(): number;
  /** Move both clocks ahead by `ms`. */
  advance(ms: number): void;
  /** Save the scripted backend's settings (from this computer). */
  settings(patch: Partial<CloudBackendSettings>): Promise<void>;
  start(
    req?: Partial<StartSessionRequestInit>,
  ): ReturnType<SandboxesEnv["server"]["services"]["sessions"]["start"]>;
  /** Start a session in the scripted sandbox and wait until its first turn is over. */
  started(req?: Partial<StartSessionRequestInit>): Promise<string>;
  send(sessionId: string, text: string): Promise<unknown>;
  status(sessionId: string): string;
  /** The session's sandbox, as the scripted provider holds it. */
  boxOf(sessionId: string): NonNullable<ReturnType<typeof fakeSandboxCloud.sandboxes.get>>;
  /** The `data.event` of the session's sandbox notes, oldest first. */
  notes(sessionId: string): string[];
  items(sessionId: string, kinds: Item["kind"][]): Item[];
}

export async function createLifecycleEnv(
  opts: Parameters<typeof createSandboxesEnv>[0] = {},
): Promise<LifecycleEnv> {
  const env = await createSandboxesEnv(opts);
  const sandboxes = env.server.services.sandboxes as HardenSandboxService;
  const lifecycle = hardenLifecycleOf(sandboxes) as SandboxLifecycle;
  lifecycle.manual = true;
  let clock = Date.now();
  lifecycle.now = () => clock;
  fakeSandboxCloud.now = () => clock;
  // A public link's lifetime is counted on the same clock (C9, the final review's I-D).
  if (sandboxes.publicLinks) sandboxes.publicLinks.now = () => clock;
  const { services } = env.server;
  const recordOf = (sessionId: string) =>
    env.server.runners.list().find((r) => r.sessionId === sessionId && r.state !== "deleted");
  const out: LifecycleEnv = {
    ...env,
    sandboxes,
    lifecycle,
    now: () => clock,
    advance(ms) {
      clock += ms;
    },
    async settings(patch) {
      const res = await env.call("PUT", "/settings", {
        defaultBackend: "local",
        backends: { [FAKE]: { ...defaultCloudBackendSettings(true), ...patch } },
        projects: {},
      });
      if (res.status !== 200) throw new Error(`settings: ${res.status} ${res.text}`);
    },
    start(req = {}) {
      return services.sessions.start(
        StartSessionRequest.parse({
          projectId: env.projectId,
          provider: "fake",
          hardenPlacement: FAKE,
          input: { text: "work", attachments: [] },
          ...req,
        }),
      );
    },
    async started(req = {}) {
      const result = await out.start(req);
      if (result.status !== "started") throw new Error(`not started: ${result.status}`);
      await services.sessions.launching.get(result.sessionId);
      await waitUntil(() => recordOf(result.sessionId)?.state === "connected");
      await waitUntil(() => out.status(result.sessionId) === "idle");
      return result.sessionId;
    },
    send(sessionId, text) {
      return services.sessions.send(sessionId, SendMessageRequest.parse({ input: { text } }));
    },
    status: (sessionId) => services.sessionRepo.get(sessionId).status,
    boxOf(sessionId) {
      const name = recordOf(sessionId)?.sandboxRef;
      const box = name ? fakeSandboxCloud.sandboxes.get(name) : undefined;
      if (!box) throw new Error(`no sandbox for ${sessionId}`);
      return box;
    },
    items(sessionId, kinds) {
      return services.sessionRepo.rootItems(services.sessionRepo.get(sessionId), kinds);
    },
    notes(sessionId) {
      return out
        .items(sessionId, ["notice"])
        .flatMap((item) =>
          item.kind === "notice" && item.code === HARDEN_SANDBOX_NOTICE
            ? [String((item.data as { event?: string } | undefined)?.event)]
            : [],
        );
    },
  };
  return out;
}
