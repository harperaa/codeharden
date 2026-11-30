import {
  defaultCloudBackendSettings,
  SendMessageRequest,
  StartSessionRequest,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { createLifecycleEnv } from "./support/harden-lifecycle-env";
import { createSandboxesEnv, FAKE, type SandboxesEnv } from "./support/harden-sandboxes-env";
import {
  FAKE_KEY,
  FAKE_KEY_PRINT,
  recordOf,
  replies,
  setFakeKey,
  watchCommands,
} from "./support/harden-sign-in-env";
import { waitUntil } from "./support/harness";

/**
 * Every new link to a sandbox's runner carries the session's sign-in again before anything else
 * reaches the runner (cloud sandboxes phase C6): a server restart's reattach and a run cap's
 * rollover here, a wake in `harden-sandbox-sign-in.test.ts`. A runner that started again has an
 * empty memory, so without this its session would resume signed out.
 */

const MIN = 60_000;
let close: (() => Promise<void>) | undefined;
let watch: ReturnType<typeof watchCommands> | undefined;
afterEach(async () => {
  watch?.restore();
  await close?.();
  close = undefined;
});

const toRecord = (w: ReturnType<typeof watchCommands>, recordId: string) =>
  w.sent.filter((s) => s.recordId === recordId);

describe("a new link", () => {
  it("after a server restart sends the key before the session resumes", async () => {
    const env: SandboxesEnv = await createSandboxesEnv();
    close = () => env.close();
    watch = watchCommands();
    await env.call("PUT", "/settings", {
      defaultBackend: "local",
      backends: { [FAKE]: defaultCloudBackendSettings(true) },
      projects: {},
    });
    await setFakeKey(env);
    const started = await env.server.services.sessions.start(
      StartSessionRequest.parse({
        projectId: env.projectId,
        provider: "fake-keyed",
        hardenPlacement: FAKE,
        input: { text: "before the restart", attachments: [] },
      }),
    );
    if (started.status !== "started") throw new Error(started.status);
    const id = started.sessionId;
    await env.server.services.sessions.launching.get(id);
    await waitUntil(() => replies(env, id).some((t) => t.includes("before the restart")));
    const record = recordOf(env, id)?.id as string;
    expect(toRecord(watch, record)).toHaveLength(1);

    await env.restart();
    const client = env.server.runners.client(record);
    await waitUntil(() => client?.status.state === "connected");
    // The reattached link carried the key, as the first command on it.
    await waitUntil(() => toRecord(watch as never, record).length === 2);
    const again = toRecord(watch, record)[1];
    expect(again?.providers).toEqual({ "fake-keyed": { FAKE_KEYED_API_KEY: FAKE_KEY } });
    expect(again?.before).toEqual([]);

    await env.server.services.sessions.send(
      id,
      SendMessageRequest.parse({ input: { text: "after the restart" } }),
    );
    await waitUntil(() => replies(env, id).some((t) => t.includes("after the restart")));
    expect(replies(env, id).at(-1)).toBe(`Echo: after the restart [key ${FAKE_KEY_PRINT}]`);
  });

  it("after a rollover sends the key before the session's next turn", async () => {
    fakeSandboxCloud.capabilities = { ...DEFAULT_FAKE_CAPABILITIES, maxRunMs: 45 * MIN };
    const env = await createLifecycleEnv();
    close = () => env.close();
    watch = watchCommands();
    await setFakeKey(env);
    const id = await env.started({ provider: "fake-keyed" });
    const box = env.boxOf(id);
    const firstRun = box.runStartedAt;
    const record = recordOf(env, id)?.id as string;
    expect(toRecord(watch, record)).toHaveLength(1);

    env.advance(36 * MIN);
    await env.lifecycle.tick();
    expect(box.runStartedAt).not.toBe(firstRun);
    expect(env.notes(id)).toEqual(["rolled_over"]);
    // The rollover's new run started the runner again: its new link was sent the key first.
    expect(toRecord(watch, record)).toHaveLength(2);
    expect(toRecord(watch, record)[1]?.before).toEqual([]);

    await env.send(id, "after the rollover");
    await waitUntil(() => replies(env, id).some((t) => t.includes("after the rollover")));
    expect(replies(env, id).at(-1)).toBe(`Echo: after the rollover [key ${FAKE_KEY_PRINT}]`);
  });
});
