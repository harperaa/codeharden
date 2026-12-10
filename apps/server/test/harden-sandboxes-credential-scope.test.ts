import { HardenSandboxesSettingsView, StartSessionRequest } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_SANDBOX_TOKEN, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { createSandboxesEnv, FAKE, type SandboxesEnv } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";

/**
 * A credential that says where sandboxes are made (Vercel's team and project, `scope`): changing
 * or removing it while this install has sandboxes there would leave them out of the app's reach,
 * still billed. The server refuses that and names them; once it changes, the runner images
 * prepared under the previous value are forgotten. The scripted backend's test token plays the
 * project id here (`tokenIsScope`).
 */

let env: SandboxesEnv;
beforeEach(async () => {
  env = await createSandboxesEnv();
  await env.server.services.projects.update(env.projectId, { execution: { backend: FAKE } });
  fakeSandboxCloud.tokenIsScope = true;
});
afterEach(() => env.close());

const PATH = `/settings/credentials/${FAKE_SANDBOX_TOKEN}`;
const sandboxes = () => env.server.services.sandboxes as HardenSandboxService;
const stored = () => env.server.services.secrets.get(FAKE_SANDBOX_TOKEN);
const IMAGE = {
  image: "snap_previous",
  region: null,
  version: "0.0.0",
  digest: "d",
  createdAt: "2026-12-01T10:00:00.000Z",
  sizeBytes: null,
};

async function startSession(): Promise<string> {
  const started = await env.server.services.sessions.start(
    StartSessionRequest.parse({
      projectId: env.projectId,
      provider: "fake",
      input: { text: "work", attachments: [] },
    }),
  );
  if (started.status !== "started") throw new Error("the session didn't start");
  const id = started.sessionId;
  await env.server.services.sessions.launching.get(id);
  await waitUntil(() => env.server.services.sessionRepo.get(id).status === "idle");
  return env.server.runners.list().find((r) => r.sessionId === id)?.sandboxRef as string;
}

describe("a credential that says where sandboxes are made", () => {
  it("is shown as such on the page", async () => {
    const view = HardenSandboxesSettingsView.parse((await env.call("GET", "/settings")).body);
    expect(view.backends[0]?.credentials[0]).toMatchObject({
      key: FAKE_SANDBOX_TOKEN,
      scope: true,
    });
  });

  it("can't change or go while a sandbox is there; after its delete it changes and the images are forgotten", async () => {
    expect((await env.call("PUT", PATH, { value: "prj_first" })).status).toBe(200);
    const name = await startSession();
    sandboxes().config.store.setSnapshots(FAKE, [IMAGE]);

    const change = await env.call("PUT", PATH, { value: "prj_second" });
    expect(change.status).toBe(409);
    expect(change.text).toContain("sandboxes_under_scope");
    expect(change.text).toContain(name);
    expect(change.text).toContain("Nothing was changed");
    expect(await stored()).toBe("prj_first");
    const removal = await env.call("DELETE", PATH);
    expect(removal.status).toBe(409);
    expect(await stored()).toBe("prj_first");
    expect(sandboxes().config.store.snapshots(FAKE)).toHaveLength(1);

    // The same value again doesn't move anything.
    expect((await env.call("PUT", PATH, { value: " prj_first " })).status).toBe(200);
    expect(sandboxes().config.store.snapshots(FAKE)).toHaveLength(1);

    const deleted = await env.call("POST", `/sandboxes/${name}/delete`, {
      backend: FAKE,
      force: true,
    });
    expect(deleted.status).toBe(200);
    const moved = await env.call("PUT", PATH, { value: "prj_second" });
    expect(moved.status).toBe(200);
    expect(await stored()).toBe("prj_second");
    expect(sandboxes().config.store.snapshots(FAKE)).toEqual([]);
    expect(HardenSandboxesSettingsView.parse(moved.body).backends[0]?.snapshots).toEqual([]);
    expect(env.logs.join("\n")).toContain("snap_previous stays under the previous one");
    expect(env.logs.join("\n")).not.toContain("prj_second");
  });

  it("when the provider can't be asked: the server's records decide, and a removal is the way out", async () => {
    expect((await env.call("PUT", PATH, { value: "prj_first" })).status).toBe(200);
    const name = await startSession();
    fakeSandboxCloud.failList = new Error("unreachable");

    const change = await env.call("PUT", PATH, { value: "prj_second" });
    expect(change.status).toBe(409);
    expect(change.text).toContain("scope_unchecked");
    expect(await stored()).toBe("prj_first");

    const removal = await env.call("DELETE", PATH);
    expect(removal.status).toBe(200);
    expect(await stored()).toBeNull();
    expect(env.logs.join("\n")).toContain(`may still be under the previous one: ${name}`);
  });

  it("a value that never made anything (a typo) changes even when the provider can't be asked", async () => {
    expect((await env.call("PUT", PATH, { value: "prj_typo" })).status).toBe(200);
    fakeSandboxCloud.failList = new Error("404 project not found");
    expect((await env.call("PUT", PATH, { value: "prj_right" })).status).toBe(200);
    expect(await stored()).toBe("prj_right");
  });

  it("waits for a runner image being prepared: its image would come back after being forgotten", async () => {
    expect((await env.call("PUT", PATH, { value: "prj_first" })).status).toBe(200);
    const backend = await sandboxes().cloud.backend(FAKE);
    if (!backend) throw new Error("no scripted backend");
    let finish: (made: { image: string }) => void = () => undefined;
    const running = backend.preparation.run(
      () => new Promise<{ image: string }>((resolve) => (finish = resolve)),
    );

    const change = await env.call("PUT", PATH, { value: "prj_second" });
    expect(change.status).toBe(409);
    expect(change.text).toContain("scope_preparing");
    expect((await env.call("DELETE", PATH)).status).toBe(409);
    expect(await stored()).toBe("prj_first");

    finish({ image: "snap_made" });
    await running;
    expect((await env.call("PUT", PATH, { value: "prj_second" })).status).toBe(200);
    expect(await stored()).toBe("prj_second");
  });
});
