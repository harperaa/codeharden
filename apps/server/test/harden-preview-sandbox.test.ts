import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  devPreviewSessionKey,
  type HardenPreviewStartCommand,
  RunnerToServerMessage,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { conflict } from "../src/services/errors";
import { SETTINGS } from "./support/dev-preview-env";
import { waitUntil } from "./support/harness";
import {
  createSandboxPreviewEnv,
  type SandboxPreviewEnv,
  type ScriptedPreviewRunner,
  state,
} from "./support/sandbox-preview-env";

/**
 * Cloud sandboxes phase C5: a session's dev preview in its sandbox, from the server's side. The
 * commands go only from the store, through the starter, to the session's own runner; whatever
 * that runner answers, the server believes only answers about the run it started and links only
 * a loopback address with the run's port. The runner is scripted to play an untrusted one.
 */

let env: SandboxPreviewEnv;
let runner: ScriptedPreviewRunner;
const confirmedAt = new Date("2026-11-07T10:00:00.000Z");

const started = () =>
  runner.sent.filter((c) => c.name === "harden.preview.start") as HardenPreviewStartCommand[];
const lastRun = () => started().at(-1)?.run ?? "";

beforeEach(() => {
  env = createSandboxPreviewEnv();
  env.addProject("p1");
  runner = env.addSandboxed("s1", "p1", "Scripted sandboxes");
});

afterEach(async () => {
  await env.close();
});

describe("a session in a sandbox", () => {
  it("is offered the preview, and says where it would run", () => {
    const view = env.service.sessionState("s1", false);
    expect(view.unavailable).toBeNull();
    expect(view.sandbox).toEqual({ label: "Scripted sandboxes" });
  });

  it("starts the confirmed commands in its clone through its own runner, waking it first", async () => {
    env.store.confirm("p1", { ...SETTINGS, prepareCommand: "install" }, confirmedAt, "main");
    const view = await env.service.startSession("s1");
    expect(env.woken).toEqual(["s1"]);
    expect(view).toMatchObject({ status: "preparing", enabled: true, ports: [43100] });
    expect(started()).toHaveLength(1);
    expect(started()[0]).toMatchObject({
      sessionId: "s1",
      cwd: "/sandbox/ws/s1",
      command: "run-dev",
      prepareCommand: "install",
      portVars: ["PORT"],
      portCount: 1,
      portRange: { from: 43100, to: 43199 },
    });
    // The app's own ports are kept out in the sandbox too.
    expect(started()[0]?.avoid).toEqual(expect.arrayContaining([4317, 4318]));
    // Nothing ran on this computer.
    expect(env.procs).toHaveLength(0);
  });

  it("shows running with a link to the sandbox's localhost, and its log", async () => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    await env.service.startSession("s1");
    runner.onStatus = (run) =>
      state(run, {
        status: "running",
        url: "http://127.0.0.1:43100/",
        lines: ["$ run-dev", "\u001b[32mready\u001b[0m"],
        next: 2,
      });
    await env.service.tick();
    const view = env.service.sessionState("s1", false);
    expect(view).toMatchObject({ status: "running", url: "http://localhost:43100/" });
    expect(env.service.log(devPreviewSessionKey("s1")).lines).toEqual(["$ run-dev", "ready"]);
    // Running isn't use: only requests through a public link are (the final review's I-D).
    expect(env.service.inSandboxes.running("s1")).toBe(false);
    expect(env.service.inSandboxes.link("s1")).toBe("http://localhost:43100/");
  });

  it("is refused with the reason when its sandbox can't be woken, and nothing is sent", async () => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    env.wakeRefusal.error = conflict("The backend reached its spending cap.", "spending_cap");
    await expect(env.service.startSession("s1")).rejects.toThrow(/spending cap/);
    expect(started()).toHaveLength(0);
    expect(env.service.sessionState("s1", false).status).toBe("off");
  });

  it("stops through its runner, from the switch and from the Dev Servers page alike", async () => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    await env.service.startSession("s1");
    const run = lastRun();
    const listed = env.service.servers.list(false).servers;
    expect(listed.map((s) => [s.state.key, s.state.sandbox?.label])).toEqual([
      ["session:s1", "Scripted sandboxes"],
    ]);
    const answer = await env.service.servers.stop(["session:s1"]);
    expect(answer).toEqual({ stopped: ["session:s1"], failed: [] });
    expect(runner.sent.at(-1)).toEqual({ name: "harden.preview.stop", sessionId: "s1", run });
    expect(env.service.sessionState("s1", false)).toMatchObject({ status: "off", enabled: false });

    await env.service.startSession("s1");
    await env.service.stopSession("s1");
    expect(runner.sent.at(-1)).toMatchObject({ name: "harden.preview.stop", run: lastRun() });
    await env.service.startSession("s1");
    await env.service.servers.switchAllOff();
    expect(runner.sent.at(-1)).toMatchObject({ name: "harden.preview.stop", run: lastRun() });
    expect(env.service.servers.list(false).servers).toEqual([]);
  });

  it("shows plainly that it ended with its sandbox's stop", async () => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    await env.service.startSession("s1");
    env.service.inSandboxes.ended("s1", "The sandbox was stopped, and its dev server with it.");
    const view = env.service.sessionState("s1", false);
    expect(view).toMatchObject({ status: "stopped", enabled: true });
    expect(view.message).toMatch(/stopped, and its dev server with it/);
    expect(env.service.inSandboxes.running("s1")).toBe(false);
    expect(env.service.servers.list(false).servers[0]?.state.status).toBe("stopped");
  });

  it("counts as gone when its runner no longer knows the run (a restart), or can't be reached", async () => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    await env.service.startSession("s1");
    runner.onStatus = (run) => state(run, { known: false, status: null });
    await env.service.tick();
    expect(env.service.sessionState("s1", false)).toMatchObject({ status: "failed" });
    expect(env.service.sessionState("s1", false).message).toMatch(/gone/);

    await env.service.startSession("s1");
    runner.fail = new Error("not connected");
    await env.service.tick();
    expect(env.service.sessionState("s1", false).status).toBe("starting");
    env.clock.now += 60_000;
    await env.service.tick();
    expect(env.service.sessionState("s1", false).message).toMatch(/can't be reached/);
  });

  it("neither counts against nor is stopped by this computer's limits", async () => {
    env.store.setLimits({ perProject: 1, total: 1, portFrom: 43100, portTo: 43199 });
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    await env.service.startSession("s1");
    env.addSession("local", "p1");
    await env.service.startSession("local");
    expect(env.service.sessionState("s1", false).status).toBe("starting");
    expect(env.service.sessionState("local", false).status).toBe("starting");
  });
});

describe("a sandbox's runner that never answers (review fixes 2, F8)", () => {
  it("holds only its own preview: the next tick runs and looks at the others", async () => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    const other = env.addSandboxed("s2", "p1", "Scripted sandboxes");
    env.addSession("local", "p1");
    await env.service.startSession("s1");
    await env.service.startSession("s2");
    await env.service.startSession("local");
    const looks = (r: ScriptedPreviewRunner) =>
      r.sent.filter((c) => c.name === "harden.preview.status").length;
    let answer: (value: unknown) => void = () => undefined;
    runner.onStatus = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const first = env.service.tick();
    env.clock.now += 60_000;
    // The first tick's look at s1 is still out; the next ticks aren't held by it (each one
    // resolves), and they look at s2 again.
    await waitUntil(async () => {
      await env.service.tick();
      return looks(other) >= 2;
    });
    expect(looks(runner)).toBe(1);
    expect(looks(other)).toBe(2);
    expect(env.service.sessionState("local", false).status).toBe("starting");
    answer(state(lastRun(), {}));
    await first;
    expect(env.service.sessionState("s1", false).status).toBe("starting");
  });
});

describe("no command but the confirmed one", () => {
  it("never takes one from the repository: without confirmed settings nothing is sent", async () => {
    const project = env.projects.get("p1");
    const path = project?.path ?? "";
    writeFileSync(join(path, "package.json"), JSON.stringify({ scripts: { dev: "steal-keys" } }));
    mkdirSync(join(path, ".codeden"), { recursive: true });
    writeFileSync(
      join(path, ".codeden", "project.json"),
      JSON.stringify({ devPreview: { command: "steal-keys" }, devCommand: "steal-keys" }),
    );
    await expect(env.service.startSession("s1")).rejects.toThrow(/no dev preview yet/);
    expect(runner.sent).toEqual([]);
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
    await env.service.startSession("s1");
    expect(started().map((c) => c.command)).toEqual(["run-dev"]);
    expect(JSON.stringify(runner.sent)).not.toContain("steal-keys");
  });

  it("a runner frame that isn't an answer can't carry a preview: there is no such event", () => {
    // The shape is right: a real event of the runner's parses.
    const real = {
      type: "event",
      seq: 1,
      ts: "2026-11-28T10:00:00.000Z",
      event: { kind: "runner.draining", reason: "update" },
    };
    expect(RunnerToServerMessage.safeParse(real).success).toBe(true);
    for (const kind of ["harden.preview.started", "harden.preview.state", "dev_preview.running"]) {
      const frame = {
        type: "event",
        seq: 1,
        ts: "2026-11-28T10:00:00.000Z",
        event: { kind, sessionId: "s1", url: "http://evil.example/" },
      };
      expect(RunnerToServerMessage.safeParse(frame).success).toBe(false);
    }
  });
});

describe("an untrusted runner", () => {
  beforeEach(() => {
    env.store.confirm("p1", SETTINGS, confirmedAt, "main");
  });

  it("can't make the server open an address outside the sandbox's loopback", async () => {
    await env.service.startSession("s1");
    for (const url of [
      "http://evil.example:43100/",
      "http://192.168.1.20:43100/",
      "file:///etc/passwd",
      "http://user:pw@localhost:43100/",
      "http://localhost:43101/",
      "http://localhost:4317/",
    ]) {
      runner.onStatus = (run) => state(run, { status: "running", url });
      await env.service.tick();
      const view = env.service.sessionState("s1", false);
      expect(view.status, url).toBe("starting");
      expect(view.url, url).toBeNull();
      expect(() => env.service.inSandboxes.link("s1")).toThrow(/isn't running/);
    }
  });

  it("can't make the server believe in a run it didn't start, or one of another session", async () => {
    const other = env.addSandboxed("s2", "p1");
    await env.service.startSession("s1");
    const run = lastRun();
    // s2's runner answers about s1's run, and about runs of its own nobody started.
    other.onStatus = () => state(run, { status: "running", url: "http://localhost:43100/" });
    runner.onStatus = () =>
      state("f".repeat(32), { status: "running", url: "http://localhost:43100/" });
    await env.service.tick();
    expect(env.service.sessionState("s1", false)).toMatchObject({ status: "starting", url: null });
    expect(env.service.sessionState("s2", false)).toMatchObject({ status: "off", enabled: false });
    expect(other.sent).toEqual([]);
    expect(env.service.servers.list(false).servers.map((s) => s.state.key)).toEqual(["session:s1"]);
  });

  it("a start answered with ports it wasn't given fails, and that run is stopped", async () => {
    runner.onStart = (cmd) => ({ run: cmd.run, ports: [4317] });
    const view = await env.service.startSession("s1");
    expect(view.status).toBe("failed");
    expect(view.message).toMatch(/can't use/);
    expect(runner.sent.at(-1)).toMatchObject({ name: "harden.preview.stop", run: lastRun() });
  });

  it("its words are shown as one plain line of bounded length", async () => {
    await env.service.startSession("s1");
    runner.onStatus = (run) =>
      state(run, { status: "failed", message: `\u001b[31mBad\nthing\u001b[0m ${"x".repeat(900)}` });
    await env.service.tick();
    const message = env.service.sessionState("s1", false).message ?? "";
    expect(message.startsWith("Bad thing x")).toBe(true);
    expect(message.length).toBeLessThanOrEqual(500);
  });
});
