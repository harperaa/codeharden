import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultCloudBackendSettings,
  type HardenPrepareStatus,
  HardenSandboxesStatus,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installId } from "../src/execution/docker/backend";
import { SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import {
  resetVercelDriverSeam,
  vercelDriverSeam,
} from "../src/harden/sandboxes/drivers/vercel/seam";
import { FakeVercel } from "./support/fake-vercel";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { PHONE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";

/**
 * A Fake session in a Vercel sandbox through the server's own path (phase C7): the Vercel driver
 * over a scripted SDK whose runner and link are in-process runners, the lifecycle on the test
 * clock. No network, no account.
 */

const VERCEL = "vercel-sandbox";
const TOKEN = "vcp_FAKE-c7-session-9e8d7c6b-NOT-A-REAL-TOKEN";
const MIN = 60_000;

let env: LifecycleEnv;
let fake: FakeVercel;
let cloudDir: string;

beforeEach(async () => {
  cloudDir = mkdtempSync(join(tmpdir(), "harden-vercel-session-"));
  fake = new FakeVercel(cloudDir);
  Object.assign(vercelDriverSeam, {
    load: true,
    clients: fake.clients,
    sleep: async () => undefined,
    recipe: () => ({
      files: [{ path: "prepare.sh", data: Buffer.from("#!/bin/sh\necho done\n") }],
      digest: "digest-session",
    }),
  });
  env = await createLifecycleEnv();
  fake.now = () => env.now();
  vercelDriverSeam.now = () => env.now();
  for (const [key, value] of [
    ["harden.vercel.token", TOKEN],
    ["harden.vercel.team-id", "team_test"],
    ["harden.vercel.project-id", "prj_test"],
  ]) {
    const res = await env.call("PUT", `/settings/credentials/${key}`, { value });
    if (res.status !== 200) throw new Error(`credential: ${res.status} ${res.text}`);
  }
  const res = await env.call("PUT", "/settings", {
    defaultBackend: "local",
    backends: { [VERCEL]: defaultCloudBackendSettings(true) },
    projects: {},
  });
  if (res.status !== 200) throw new Error(`settings: ${res.status} ${res.text}`);
});

afterEach(async () => {
  await env.close();
  await fake.close();
  resetVercelDriverSeam();
  rmSync(cloudDir, { recursive: true, force: true });
});

const recordOf = (sessionId: string) =>
  env.server.runners.list().find((r) => r.sessionId === sessionId && r.state !== "deleted");
const boxOf = (sessionId: string) => {
  const box = fake.boxes.get(recordOf(sessionId)?.sandboxRef ?? "");
  if (!box) throw new Error(`no Vercel sandbox for ${sessionId}`);
  return box;
};
const userTexts = (id: string) =>
  env.items(id, ["user_message"]).map((i) => (i.kind === "user_message" ? i.input.text : ""));
const runnerStarts = (name: string) =>
  fake.commandsOf(name).filter((c) => c.cmd === "codeden-runner");

/** Every file under `dir`, read as bytes. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? filesUnder(path)
      : [readFileSync(path).toString("latin1")];
  });
}

describe("a Fake session in a Vercel sandbox", () => {
  it("is made from the runner snapshot, restricted, its runner started as Vercel's, and its turns go over the link", async () => {
    const id = await env.started({ hardenPlacement: VERCEL });
    const box = boxOf(id);
    expect(box.params.source.type).toBe("snapshot");
    const snapshotId = box.params.source.type === "snapshot" ? box.params.source.snapshotId : "";
    expect(fake.snapshots.has(snapshotId)).toBe(true);
    expect(box.params.networkPolicy).toMatchObject({
      allow: expect.arrayContaining(["github.com"]),
    });
    expect(box.params.tags[SANDBOX_LABELS.session]).toBe(id);
    expect(box.params.tags[SANDBOX_LABELS.install]).toBe(installId(env.home));
    const [runner] = runnerStarts(box.name);
    expect(runner?.args).toEqual(
      expect.arrayContaining(["--backend", VERCEL, "--home", "/vercel/.codeharden"]),
    );
    // The link carried the first turn, and carries the next.
    expect(userTexts(id)).toEqual(["work"]);
    await env.send(id, "and again");
    await waitUntil(() => env.status(id) === "idle" && userTexts(id).length === 2);
    // The page shows the preparation that ran for the first start.
    const prepared = (await env.call("GET", `/prepare?backend=${VERCEL}`))
      .body as HardenPrepareStatus;
    expect(prepared).toMatchObject({ state: "done", image: snapshotId });
    // The runner was told its network is restricted.
    expect(env.logs.join("\n")).toMatch(/network restricted/);
    // The runner image's builder ran on the account: its run is in the ledger (review of C7, M5).
    const builder = [...fake.calls]
      .filter((c) => c.op === "create")
      .map((c) => (JSON.parse(c.args) as { name: string }).name)
      .find((n) => n.startsWith("ch-build-"));
    expect(builder).toBeDefined();
    expect(env.sandboxes.ledger.db.rows({ sandbox: builder }).length).toBeGreaterThan(0);
  });

  it("prepares the runner image from this computer only (review of C7, M5)", async () => {
    const res = await env.call("POST", "/prepare", { backend: VERCEL }, PHONE);
    expect(res.status).toBe(403);
  });

  it("stops after 5 idle minutes, books the run, and a message resumes it with the runner started again", async () => {
    const id = await env.started({ hardenPlacement: VERCEL });
    const box = boxOf(id);
    await env.lifecycle.tick();
    env.advance(5 * MIN);
    await env.lifecycle.tick();
    expect(box.status).toBe("stopped");
    expect(env.notes(id)).toEqual(["idle_stop"]);
    const status = HardenSandboxesStatus.parse((await env.call("GET", "/status")).body);
    expect(status.backends.find((b) => b.backend === VERCEL)?.spend?.monthUsd).toBeGreaterThan(0);

    fake.calls.length = 0;
    await env.send(id, "wake up");
    expect(fake.calls.map((c) => c.op)).toContain("resume");
    expect(runnerStarts(box.name)).toHaveLength(2);
    await waitUntil(() => env.status(id) === "idle" && userTexts(id).includes("wake up"));
    expect(env.notes(id)).toEqual(["idle_stop", "woken"]);
  });

  it("the sweep stops this install's sandbox that no session uses, and leaves another install's", async () => {
    const backend = await env.sandboxes.cloud.backend(VERCEL);
    if (!backend) throw new Error("no Vercel backend");
    const base = {
      sessionId: "22222222-2222-4222-8222-222222222222",
      projectId: "gone",
      image: "snap_x",
      size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU" },
      region: null,
    };
    const { name: orphan } = await backend.driver.create({
      ...base,
      recordId: "orphan1",
      labels: { [SANDBOX_LABELS.install]: installId(env.home) },
    });
    backend.created?.add(orphan);
    const { name: other } = await backend.driver.create({
      ...base,
      recordId: "other1",
      labels: { [SANDBOX_LABELS.install]: "another-install" },
    });
    env.advance(11 * MIN);
    expect(await env.lifecycle.sweep()).toContain(orphan);
    expect(fake.boxes.get(orphan)?.status).toBe("stopped");
    expect(fake.boxes.get(other)?.status).toBe("running");
    // Stopped, never deleted.
    expect(fake.calls.map((c) => c.op)).not.toContain("delete");
  });

  it("keeps the token out of every call, file, log and event", async () => {
    const id = await env.started({ hardenPlacement: VERCEL });
    await env.lifecycle.tick();
    env.advance(5 * MIN);
    await env.lifecycle.tick();
    await env.send(id, "back");
    await waitUntil(() => env.status(id) === "idle" && userTexts(id).includes("back"));
    expect(JSON.stringify(fake.calls)).not.toContain(TOKEN);
    expect(env.logs.join("\n")).not.toContain(TOKEN);
    for (const text of filesUnder(env.home)) expect(text).not.toContain(TOKEN);
    for (const text of filesUnder(cloudDir)) expect(text).not.toContain(TOKEN);
    // The runner command and the link were given no environment, and no token as an argument.
    for (const box of fake.boxes.values()) {
      for (const cmd of box.commands.values()) expect(cmd.args.join(" ")).not.toContain(TOKEN);
    }
    expect(fake.credentials.every((c) => c.token === TOKEN)).toBe(true);
  });
});
