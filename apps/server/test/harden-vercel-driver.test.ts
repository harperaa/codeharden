import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CloudRunnerSnapshot,
  type CloudSandboxSpecInit,
  restrictedNetwork,
  VERCEL_RUNNER_BASE_IMAGE,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { CALL_DEADLINE_MS } from "../src/harden/sandboxes/drivers/vercel/deadline";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import { BUILDER_TAG } from "../src/harden/sandboxes/drivers/vercel/prepare";
import { VERCEL_UPLOAD_DIR } from "../src/harden/sandboxes/drivers/vercel/recipe";
import { driverContract } from "./support/driver-contract";
import { FakeVercel } from "./support/fake-vercel";
import { waitUntil } from "./support/harness";

/**
 * The Vercel driver over a scripted SDK (phase C7): no network, no account, no real timers (its
 * waits are given a sleep that returns at once). The token is distinctive, so a grep over every
 * call the SDK was given, the files uploaded, the logs and the files the driver writes finds it if
 * it leaked anywhere.
 */

const TOKEN = "vcp_FAKE-c7-token-1f2e3d4c-NOT-A-REAL-TOKEN";
const INSTALL = "install-c7";

interface Env {
  dir: string;
  fake: FakeVercel;
  driver: VercelSandboxDriver;
  backend: CloudExecutionBackend;
  book: CloudRunnerSnapshot[];
  logs: string[];
  slept: number[];
  secrets: Record<string, string>;
  clock: { at: number };
  /** A new driver over the same folders and account (a server restart). */
  again(): VercelSandboxDriver;
}

function makeEnv(): Env {
  const dir = mkdtempSync(join(tmpdir(), "harden-vercel-"));
  const fake = new FakeVercel(join(dir, "cloud"));
  const clock = { at: Date.parse("2026-11-28T15:00:00Z") };
  fake.now = () => clock.at;
  const env = {
    dir,
    fake,
    book: [] as CloudRunnerSnapshot[],
    logs: [] as string[],
    slept: [] as number[],
    secrets: {
      "harden.vercel.token": TOKEN,
      "harden.vercel.team-id": "team_test",
      "harden.vercel.project-id": "prj_test",
    } as Record<string, string>,
    clock,
  } as Env;
  const make = () =>
    new VercelSandboxDriver({
      root: join(dir, "driver"),
      env: { secret: async (key) => env.secrets[key] ?? null },
      installId: INSTALL,
      log: (line) => env.logs.push(line),
      clients: fake.clients,
      snapshots: () => ({ list: () => env.book, set: (list) => (env.book = list) }),
      sleep: async (ms) => {
        env.slept.push(ms);
      },
      now: () => clock.at,
      recipe: () => ({
        files: [
          { path: "codeden/dist/runner.js", data: Buffer.from("// runner") },
          { path: "prepare.sh", data: Buffer.from("#!/bin/sh\necho done\n") },
        ],
        digest: "digest-1",
      }),
    });
  env.driver = make();
  env.backend = new CloudExecutionBackend(env.driver, { fake: true, installId: INSTALL });
  env.again = make;
  return env;
}

const spec = (over: Partial<CloudSandboxSpecInit> = {}): CloudSandboxSpecInit => ({
  recordId: `rec${Math.random().toString(36).slice(2, 8)}`,
  sessionId: "11111111-1111-4111-8111-111111111111",
  projectId: "proj-1",
  image: "snap_runner",
  size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU · 2 GB" },
  region: null,
  labels: { [SANDBOX_LABELS.install]: INSTALL },
  ...over,
});

let env: Env;
beforeEach(() => {
  env = makeEnv();
});
afterEach(async () => {
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
});

/** Everything the token could have leaked into. */
function everywhere(e: Env): string {
  const files = [...e.fake.boxes.values()].flatMap((b) =>
    [...b.files.entries()].map(([path, data]) => `${path}\n${Buffer.from(data).toString()}`),
  );
  let links = "";
  try {
    links = readFileSync(join(e.dir, "driver", "links.json"), "utf8");
  } catch {
    // none written
  }
  return JSON.stringify([e.fake.calls, files, e.logs, e.book, links]);
}

driverContract("Vercel Sandbox (scripted SDK)", async () => {
  const e = makeEnv();
  return {
    backend: e.backend,
    installId: INSTALL,
    secret: TOKEN,
    make: async (labels) => (await e.driver.create(spec({ labels }))).name,
    cleanup: async () => {
      await e.fake.close();
      rmSync(e.dir, { recursive: true, force: true });
    },
  };
});

describe("test connection", () => {
  it("isn't set up without all three credentials, and asks Vercel nothing", async () => {
    delete env.secrets["harden.vercel.project-id"];
    expect(await env.driver.test()).toMatchObject({ available: false, code: "not_configured" });
    expect(env.fake.calls).toEqual([]);
  });

  it("reads the plan and its run cap: Pro runs up to 24 h, Hobby 45 minutes", async () => {
    expect(await env.driver.test()).toMatchObject({
      available: true,
      code: "ok",
      detail: "Pro plan: runs up to 24 h",
    });
    expect(env.driver.capabilities().maxRunMs).toBe(24 * 3_600_000);
    expect(env.driver.capabilities().sizes.map((s) => s.vcpus)).toEqual([1, 2, 4, 8]);
    env.fake.plan = "hobby";
    expect((await env.driver.test()).detail).toBe("Hobby plan: runs up to 45 minutes");
    expect(env.driver.capabilities().maxRunMs).toBe(45 * 60_000);
    expect(env.driver.capabilities().sizes.map((s) => s.vcpus)).toEqual([1, 2, 4]);
    // No sandbox was made, nothing billed.
    expect(env.fake.calls.map((c) => c.op)).not.toContain("create");
  });

  it("is signed out when Vercel refuses the token, and the message never carries it", async () => {
    env.fake.refuse = { status: 401, message: `invalid token ${TOKEN}` };
    const status = await env.driver.test();
    expect(status).toMatchObject({ available: false, code: "signed_out" });
    expect(JSON.stringify(status)).not.toContain(TOKEN);
  });
});

describe("making a sandbox", () => {
  it("starts it from the runner snapshot, persistent, tagged, restricted to the hosts given, with no env", async () => {
    const network = restrictedNetwork({ providerHosts: ["api.anthropic.com"], extraHosts: [] });
    const { name } = await env.driver.create(
      spec({
        network,
        labels: {
          [SANDBOX_LABELS.install]: INSTALL,
          [SANDBOX_LABELS.record]: "rec-1",
          [SANDBOX_LABELS.session]: "s-1",
          [SANDBOX_LABELS.project]: "p-1",
          [SANDBOX_LABELS.version]: "0.0.0",
        },
      }),
    );
    const [create] = env.fake.calls.filter((c) => c.op === "create");
    const params = JSON.parse(create?.args ?? "{}");
    expect(params).toMatchObject({
      name,
      source: { type: "snapshot", snapshotId: "snap_runner" },
      vcpus: 1,
      region: "iad1",
      persistent: true,
      keepLastSnapshots: 1,
    });
    expect(Object.keys(params.tags)).toHaveLength(5);
    expect(params.networkPolicy.allow).toContain("github.com");
    expect(params.networkPolicy.allow).toContain("api.anthropic.com");
    expect(params.networkPolicy.allow).not.toContain("example.com");
    expect(params).not.toHaveProperty("env");
    // "Open internet" and an empty list.
    await env.driver.create(spec({ network: { mode: "open" } }));
    await env.driver.create(spec());
    const policies = env.fake.calls
      .filter((c) => c.op === "create")
      .map((c) => JSON.parse(c.args).networkPolicy);
    expect(policies.slice(1)).toEqual(["allow-all", "deny-all"]);
  });

  it("asks again after a 429, waiting longer each time, and gives up after five", async () => {
    env.fake.rateLimited.set("list", 2);
    expect(await env.driver.list()).toEqual([]);
    expect(env.slept).toEqual([1000, 2000]);
    env.fake.rateLimited.set("list", 9);
    await expect(env.driver.list()).rejects.toMatchObject({ status: 429 });
  });
});

describe("deadlines and estimates", () => {
  afterEach(() => vi.useRealTimers());

  it("gives up on a call past its deadline", async () => {
    vi.useFakeTimers();
    env.fake.hang.add("get");
    const asked = env.driver.get("ch-anything");
    const outcome = expect(asked).rejects.toThrow(/didn't answer within 60 s/);
    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS + 1);
    await outcome;
  });

  it("leaves nothing behind when a create runs past its deadline after Vercel made the sandbox", async () => {
    vi.useFakeTimers();
    env.fake.hang.add("create");
    const made = env.driver.create(spec({ recordId: "recslow" }));
    const outcome = expect(made).rejects.toThrow(/didn't answer/);
    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS + 1);
    await outcome;
    expect(env.fake.boxes.has("ch-recslow")).toBe(false);
    expect(JSON.parse(env.fake.calls.find((c) => c.op === "delete")?.args ?? "{}")).toMatchObject({
      name: "ch-recslow",
      snapshots: true,
    });
  });

  it("estimates an hour for every size in every region it offers, at that region's rates", () => {
    const { regions, sizes } = env.driver.capabilities();
    for (const region of regions) {
      for (const size of sizes) {
        expect(env.driver.hourlyEstimateUsd(size, region.id)).toBeGreaterThan(0);
      }
    }
    const one = { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU" };
    // iad1: $0.128 an active-CPU hour + 2 GB × $0.0212.
    expect(env.driver.hourlyEstimateUsd(one, "iad1")).toBe(0.1704);
    expect(env.driver.hourlyEstimateUsd(one, null)).toBe(0.1704);
    expect(env.driver.hourlyEstimateUsd(one, "nowhere1")).toBeNull();
  });
});

describe("the runner snapshot", () => {
  it("is made once per recipe and region, from Node 24, by a builder deleted without it", async () => {
    const lines: string[] = [];
    const { image } = await env.driver.prepare((line) => lines.push(line));
    const create = JSON.parse(env.fake.calls.find((c) => c.op === "create")?.args ?? "{}");
    expect(create).toMatchObject({
      source: { type: "image", image: VERCEL_RUNNER_BASE_IMAGE },
      networkPolicy: "allow-all",
      persistent: false,
      vcpus: 1,
    });
    expect(Object.keys(create.tags)).toEqual([BUILDER_TAG]);
    const uploads = JSON.parse(env.fake.calls.find((c) => c.op === "writeFiles")?.args ?? "[]");
    expect(uploads.map((f: { path: string }) => f.path)).toEqual([
      `${VERCEL_UPLOAD_DIR}/codeden/dist/runner.js`,
      `${VERCEL_UPLOAD_DIR}/prepare.sh`,
    ]);
    const install = env.fake.calls.find(
      (c) => c.op === "runCommand" && c.args.includes("prepare.sh"),
    );
    expect(JSON.parse(install?.args ?? "{}")).toMatchObject({ cmd: "sh", sudo: true });
    const deleted = JSON.parse(env.fake.calls.find((c) => c.op === "delete")?.args ?? "{}");
    expect(deleted).toMatchObject({ snapshots: false });
    expect(env.fake.snapshots.has(image)).toBe(true);
    expect(env.book).toEqual([
      expect.objectContaining({ image, region: "iad1", digest: "digest-1" }),
    ]);
    expect(lines.join("\n")).toContain("Snapshot");

    // Ready: used as it is.
    env.fake.calls.length = 0;
    expect(await env.driver.prepare(() => undefined)).toEqual({ image });
    expect(env.fake.calls.map((c) => c.op)).toEqual(["snapshot.get"]);
  });

  it("is made again when it is about to expire, and the old one is deleted", async () => {
    const first = await env.driver.prepare(() => undefined);
    env.clock.at += 10 * 24 * 3_600_000 - 3_600_000;
    const second = await env.driver.prepare(() => undefined);
    expect(second.image).not.toBe(first.image);
    expect(env.fake.snapshots.has(first.image)).toBe(false);
    expect(env.book.map((s) => s.image)).toEqual([second.image]);
  });

  it("keeps the token out of the uploaded files, the calls, the logs and the settings", async () => {
    await env.driver.prepare(() => undefined);
    expect(everywhere(env)).not.toContain(TOKEN);
    expect(env.fake.credentials.every((c) => c.token === TOKEN)).toBe(true);
  });
});

describe("the link", () => {
  it("sends a burst written during one request in the next, in order, and reads it back", async () => {
    const { name } = await env.driver.create(spec());
    const held: Array<() => void> = [];
    env.fake.holdWrites = held;
    const link = env.driver.exec(name, ["cat"]);
    let echoed = "";
    link.stdout.on("data", (chunk: Buffer) => {
      echoed += chunk.toString();
    });
    await waitUntil(() => env.fake.commandsOf(name).length === 1);
    link.stdin.write("a\n");
    await waitUntil(() => held.length === 1);
    link.stdin.write("b\n");
    link.stdin.write("c\n");
    held.shift()?.();
    await waitUntil(() => held.length === 1);
    held.shift()?.();
    await waitUntil(() => echoed === "a\nb\nc\n");
    const [cmd] = env.fake.commandsOf(name);
    expect(cmd?.writes).toEqual(["a\n", "b\nc\n"]);
    link.kill();
  });

  it("kills the link before it when it opens again, also after a restart", async () => {
    const { name } = await env.driver.create(spec());
    const first = env.driver.exec(name, ["cat"]);
    await waitUntil(() => env.fake.commandsOf(name).length === 1);
    // The server goes away without a word: the old link is still running.
    const restarted = env.again();
    restarted.exec(name, ["cat"]);
    await waitUntil(() => env.fake.commandsOf(name).length === 2);
    const [old, current] = env.fake.commandsOf(name);
    expect(old?.killed).toBe(true);
    expect(current?.killed).toBe(false);
    const ops = env.fake.calls.map((c) => c.op);
    expect(ops.lastIndexOf("command.get")).toBeLessThan(ops.lastIndexOf("runCommand"));
    first.kill();
  });

  it("ends when a write fails for good, and the old command is killed", async () => {
    const { name } = await env.driver.create(spec());
    const link = env.driver.exec(name, ["cat"]);
    const exit = new Promise<number | null>((resolve) => link.onExit(resolve));
    await waitUntil(() => env.fake.commandsOf(name).length === 1);
    env.fake.failNextWrite = true;
    link.stdin.write("frame\n");
    expect(await exit).toBeNull();
    expect(env.fake.commandsOf(name)[0]?.killed).toBe(true);
  });

  it("never resumes a stopped sandbox by itself: the link just ends", async () => {
    const { name } = await env.driver.create(spec());
    await env.driver.stop(name);
    env.fake.calls.length = 0;
    const link = env.driver.exec(name, ["codeden", "runner-link", "--home", "/vercel/.codeharden"]);
    expect(await new Promise((resolve) => link.onExit(resolve))).toBeNull();
    expect(env.fake.calls.map((c) => c.op)).not.toContain("runCommand");
    expect(env.fake.calls.map((c) => c.op)).not.toContain("resume");
    await expect(env.driver.start(name, ["codeden-runner"])).rejects.toThrow(/isn't running/);
  });
});

describe("stop, resume, runs and removal", () => {
  it("stops keeping the disk, resumes a new run, and reports each finished run's usage", async () => {
    const { name } = await env.driver.create(spec());
    env.clock.at += 20 * 60_000;
    await env.driver.stop(name);
    expect((await env.driver.get(name))?.state).toBe("stopped");
    await env.driver.resume(name);
    expect((await env.driver.get(name))?.state).toBe("running");
    const runs = await env.driver.runs(name);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      stopReason: "stopped",
      usage: { wallMs: 20 * 60_000, activeCpuMs: 120_000, ingressBytes: 1000, egressBytes: 2000 },
    });
  });

  it("extends a running run's timeout, and its first run is capped by the plan", async () => {
    env.fake.plan = "hobby";
    await env.driver.test();
    const { name } = await env.driver.create(spec());
    const before = (await env.driver.get(name))?.runExpiresAt;
    expect(Date.parse(before ?? "") - env.clock.at).toBe(45 * 60_000);
    await env.driver.extend(name, 10 * 60_000);
    expect(Date.parse((await env.driver.get(name))?.runExpiresAt ?? "") - env.clock.at).toBe(
      55 * 60_000,
    );
  });

  it("removes a sandbox with its snapshots", async () => {
    const { name } = await env.driver.create(spec());
    const box = env.fake.boxes.get(name);
    box?.snapshots.push("snap_of_it");
    env.fake.snapshots.set("snap_of_it", {
      id: "snap_of_it",
      sandbox: name,
      status: "created",
      sizeBytes: 1,
      expiresAt: null,
      region: "iad1",
    });
    await env.driver.remove(name);
    expect(JSON.parse(env.fake.calls.find((c) => c.op === "delete")?.args ?? "{}")).toMatchObject({
      snapshots: true,
    });
    expect(env.fake.boxes.has(name)).toBe(false);
    expect(env.fake.snapshots.has("snap_of_it")).toBe(false);
    expect(everywhere(env)).not.toContain(TOKEN);
  });
});
