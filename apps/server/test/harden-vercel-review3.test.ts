import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  type CloudRunnerSnapshot,
  hardenSandboxRefFor,
  restrictedNetwork,
  type Session,
  VERCEL_SANDBOX_SDK_VERSION,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { reclaimCreate } from "../src/harden/sandboxes/cloud-paths";
import type { CloudSandboxes } from "../src/harden/sandboxes/cloud-sandboxes";
import { ComputeLedger } from "../src/harden/sandboxes/compute";
import { CreatedBook } from "../src/harden/sandboxes/created-book";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import { STDIN_BATCH_MAX, vercelLink } from "../src/harden/sandboxes/drivers/vercel/link";
import type { VercelCommand, VercelLogLine } from "../src/harden/sandboxes/drivers/vercel/port";
import { sdkLock, sandbox as sdkSandbox } from "../src/harden/sandboxes/drivers/vercel/sdk";
import { vercelTransferGbUsd } from "../src/harden/sandboxes/drivers/vercel/storage";
import { gitIdentitySeam } from "../src/harden/sandboxes/git-identity";
import { ComputeLedgerDb } from "../src/harden/sandboxes/ledger-db";
import { bookStorage } from "../src/harden/sandboxes/storage-booking";
import { sweepOrphans } from "../src/harden/sandboxes/sweep";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { FakeVercel } from "./support/fake-vercel";
import { waitUntil } from "./support/harness";
import { manualTimer } from "./support/manual-timer";

/**
 * The independent review of C7's findings on the Vercel driver and its link (I1, I2, M1, M7,
 * M8), each pinned here over scripted clients: no network, no account, no real waits.
 */

const INSTALL = "install-r3";

/** A command whose writes the test holds and records, as bytes. */
function scriptedCommand() {
  const bytes: Buffer[] = [];
  const holds: Array<() => void> = [];
  let hold = true;
  const out = new PassThrough({ objectMode: true });
  const command: VercelCommand = {
    cmdId: "cmd_1",
    exitCode: null,
    async writeStdin(data) {
      bytes.push(Buffer.from(data));
      if (hold) await new Promise<void>((resolve) => holds.push(resolve));
    },
    closeStdin: async () => undefined,
    kill: async () => undefined,
    async *logs(signal) {
      const it = out[Symbol.asyncIterator]();
      while (!signal.aborted) {
        const next = await it.next();
        if (next.done) return;
        yield next.value as VercelLogLine;
      }
    },
    wait: async () => ({ exitCode: 0 }),
  };
  return {
    command,
    bytes,
    release() {
      hold = false;
      for (const resolve of holds.splice(0)) resolve();
    },
  };
}

describe("I1: the link sends bytes, never text cut inside a character", () => {
  it("a multi-byte character on the 1 MiB batch's edge arrives whole", async () => {
    const scripted = scriptedCommand();
    const link = vercelLink({ open: async () => scripted.command });
    await new Promise((r) => setImmediate(r));
    link.stdin.write("first\n");
    await waitUntil(() => scripted.bytes.length === 1);
    const frame = `${"a".repeat(STDIN_BATCH_MAX - 1 - 6)}é${"b".repeat(10)}\n`;
    link.stdin.write(frame);
    scripted.release();
    await waitUntil(
      () => Buffer.concat(scripted.bytes).length === Buffer.byteLength(`first\n${frame}`),
    );
    expect(Buffer.concat(scripted.bytes).toString("utf8")).toBe(`first\n${frame}`);
    // The character really was cut between two requests, and nothing was replaced.
    expect(scripted.bytes.length).toBeGreaterThanOrEqual(2);
    expect(Buffer.concat(scripted.bytes).includes(Buffer.from("�"))).toBe(false);
    link.kill();
  });

  it("a frame bigger than one batch goes in several requests, byte for byte", async () => {
    const scripted = scriptedCommand();
    scripted.release();
    const link = vercelLink({ open: async () => scripted.command });
    const frame = `${"ü".repeat(STDIN_BATCH_MAX + 1234)}\n`;
    link.stdin.write(frame);
    await waitUntil(() => Buffer.concat(scripted.bytes).length === Buffer.byteLength(frame));
    expect(scripted.bytes.every((b) => b.length <= STDIN_BATCH_MAX)).toBe(true);
    expect(Buffer.concat(scripted.bytes).toString("utf8")).toBe(frame);
    link.kill();
  });
});

describe("M4: the SDK installed on demand is pinned whole", () => {
  it("ships a lock for exactly the pinned version, every package from the registry with its integrity and no install script", () => {
    const { manifest, lock } = sdkLock();
    expect(manifest).toEqual({
      name: "codeden-deps-vercel-sandbox",
      private: true,
      dependencies: { "@vercel/sandbox": VERCEL_SANDBOX_SDK_VERSION },
    });
    const packages = Object.entries(lock.packages).filter(([key]) => key !== "");
    expect(packages.length).toBeGreaterThan(10);
    expect(lock.packages["node_modules/@vercel/sandbox"]?.version).toBe(VERCEL_SANDBOX_SDK_VERSION);
    for (const [key, entry] of packages) {
      const e = entry as { resolved?: string; integrity?: string; hasInstallScript?: boolean };
      expect(key.startsWith("node_modules/")).toBe(true);
      expect(e.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(e.integrity).toMatch(/^sha512-/);
      expect(e.hasInstallScript).toBeUndefined();
    }
  });
});

describe("M1: no handle call resumes a stopped sandbox", () => {
  it("a command on a stopped sandbox fails instead of resuming it", async () => {
    let resumed = false;
    const stopped = Object.assign(new Error("Sandbox is stopped"), { response: { status: 410 } });
    const sdk = {
      name: "ch-x",
      status: "stopped",
      tags: {},
      createdAt: 0,
      // The SDK's own `Sandbox` methods resume and retry on a 410.
      runCommand: async () => {
        resumed = true;
      },
      writeFiles: async () => {
        resumed = true;
      },
      extendTimeout: async () => {
        resumed = true;
      },
      currentSession: () => ({
        runCommand: async () => {
          throw stopped;
        },
        getCommand: async () => {
          throw stopped;
        },
        writeFiles: async () => {
          throw stopped;
        },
        extendTimeout: async () => {
          throw stopped;
        },
      }),
    };
    const handle = sdkSandbox(sdk);
    await expect(handle.runCommand({ cmd: "true", args: [] })).rejects.toBe(stopped);
    await expect(handle.writeFiles([])).rejects.toBe(stopped);
    await expect(handle.extendTimeout(1000)).rejects.toBe(stopped);
    expect(resumed).toBe(false);
  });
});

interface Env {
  dir: string;
  fake: FakeVercel;
  driver: VercelSandboxDriver;
  book: CreatedBook;
  backend: CloudExecutionBackend;
  timer: ReturnType<typeof manualTimer>;
}

let env: Env;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "harden-r3-"));
  const fake = new FakeVercel(join(dir, "cloud"));
  const secrets: Record<string, string> = {
    "harden.vercel.token": "vcp_FAKE-r3",
    "harden.vercel.team-id": "team_r3",
    "harden.vercel.project-id": "prj_r3",
  };
  const driver = new VercelSandboxDriver({
    root: join(dir, "driver"),
    env: { secret: async (key) => secrets[key] ?? null },
    installId: INSTALL,
    clients: fake.clients,
    snapshots: () => ({ list: () => [], set: () => undefined }),
    sleep: async () => undefined,
  });
  const book = new CreatedBook(join(dir, "created.json"));
  const timer = manualTimer();
  const backend = new CloudExecutionBackend(driver, {
    fake: true,
    installId: INSTALL,
    created: book,
    timer,
  });
  env = { dir, fake, driver, book, backend, timer };
});
afterEach(async () => {
  env.fake.failKill = false;
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
});

const spec = (recordId: string) => ({
  recordId,
  sessionId: "11111111-1111-4111-8111-111111111111",
  projectId: "proj-r3",
  image: "snap_runner",
  cpus: 1,
  memoryMb: 2048,
  fake: true,
});

describe("I2: a create past its deadline leaves nothing running", () => {
  it("is reclaimed by its booked name now, and by the sweep when it shows up later", async () => {
    let release: () => void = () => undefined;
    env.fake.gateCreate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const made = env.backend.provision(spec("rec-slow"), {
      network: restrictedNetwork({ providerHosts: [], extraHosts: [] }),
    });
    await waitUntil(() => env.timer.pending() > 0);
    env.timer.fire();
    await expect(made).rejects.toThrow(/didn't answer create/);
    const name = env.driver.nameFor("rec-slow");
    expect(env.book.isAbandoned(name)).toBe(false);
    // What `CloudSandboxes.make` does: book it and remove it, though nothing exists yet.
    const finished: string[] = [];
    const cloud = {
      finish: async (_b: unknown, n: string) => {
        finished.push(n);
      },
      deps: { log: () => undefined },
    } as unknown as CloudSandboxes;
    await reclaimCreate(cloud, env.backend, "rec-slow", { id: "s" } as Session, 0);
    expect(env.book.isAbandoned(name)).toBe(true);
    expect(finished).toEqual([name]);
    // The provider makes it after all: the sweep removes it whatever its age, booking it first.
    release();
    await waitUntil(() => env.fake.boxes.get(name)?.status === "running");
    const sandboxes = {
      cloud: { all: async () => [env.backend], finish: cloud.finish },
      config: { missing: async () => [] },
      records: () => [],
      capacity: { holding: () => false },
    } as unknown as HardenSandboxService;
    const swept = await sweepOrphans({
      sandboxes,
      session: () => undefined,
      now: () => Date.now(),
      stop: async () => undefined,
    });
    expect(swept).toEqual([name]);
    expect(env.fake.boxes.has(name)).toBe(false);
    expect(finished).toEqual([name, name]);
    expect(env.book.has(name)).toBe(false);
  });
});

describe("M7: a label alone doesn't make a sandbox this install's", () => {
  it("lists only labelled sandboxes the book names; the first listing of an old server adopts", async () => {
    const labels = { [SANDBOX_LABELS.install]: INSTALL };
    const base = {
      sessionId: "11111111-1111-4111-8111-111111111111",
      projectId: "p",
      image: "snap",
      size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU" },
      region: null,
      labels,
    };
    const old = await env.driver.create({ ...base, recordId: "old1" });
    // A server from before the book: what it finds at its first listing is adopted, once.
    expect((await env.backend.listOwn()).map((s) => s.name)).toEqual([old.name]);
    const forged = await env.driver.create({ ...base, recordId: "forged1" });
    expect((await env.backend.listOwn()).map((s) => s.name)).toEqual([old.name]);
    expect(forged.name).not.toBe(old.name);
    const ref = await env.backend.provision(spec("mine1"), {
      network: restrictedNetwork({ providerHosts: [], extraHosts: [] }),
    });
    expect((await env.backend.listOwn()).map((s) => s.name).sort()).toEqual(
      [old.name, ref.container].sort(),
    );
    await env.backend.remove(hardenSandboxRefFor("vercel-sandbox", ref.container));
    expect(env.book.has(ref.container)).toBe(false);
  });
});

describe("I3: snapshot storage is booked, never as zero", () => {
  const NOW = Date.parse("2026-11-30T12:00:00Z");
  const ledger = () => {
    const db = new ComputeLedgerDb({ home: env.dir });
    return new ComputeLedger({ db, timezone: () => "UTC", now: () => NOW });
  };

  it("a stopped sandbox's 5 GB disk kept for the month adds about $0.40; the runner image counts; a forged one doesn't", async () => {
    const book: CloudRunnerSnapshot[] = [];
    const driver = new VercelSandboxDriver({
      root: join(env.dir, "driver2"),
      env: {
        secret: async (key) =>
          (
            ({
              "harden.vercel.token": "vcp_FAKE-r3",
              "harden.vercel.team-id": "team_r3",
              "harden.vercel.project-id": "prj_r3",
            }) as Record<string, string>
          )[key] ?? null,
      },
      installId: INSTALL,
      clients: env.fake.clients,
      snapshots: () => ({ list: () => book, set: () => undefined }),
      sleep: async () => undefined,
    });
    const backend = new CloudExecutionBackend(driver, {
      fake: true,
      installId: INSTALL,
      created: env.book,
    });
    const ref = await backend.provision(spec("disk1"), {
      network: restrictedNetwork({ providerHosts: [], extraHosts: [] }),
    });
    await env.fake.halt(ref.container);
    const made = Date.parse("2026-11-01T08:00:00Z");
    const snap = (id: string, sandbox: string, sizeBytes: number | null) =>
      env.fake.snapshots.set(id, {
        id,
        sandbox,
        status: "created",
        sizeBytes,
        expiresAt: null,
        region: "iad1",
        createdAt: made,
      });
    snap("snap_disk", ref.container, 5e9);
    // A sandbox labelled as this install's by someone else: its snapshot isn't booked (M7).
    snap("snap_forged", "ch-forged", 9e9);
    // The region's runner image (its size unknown to Vercel here: booked at the disk's bound).
    snap("snap_runner", "builder", null);
    book.push({
      image: "snap_runner",
      region: "iad1",
      version: "0",
      digest: "d",
      createdAt: new Date(made).toISOString(),
      sizeBytes: null,
    });
    const l = ledger();
    const written = await bookStorage({ ledger: l, now: () => NOW }, backend);
    // 30 days of November for each of the two snapshots.
    expect(written).toBe(60);
    const rows = l.db.rows({ backend: "vercel-sandbox" });
    // A sandbox's snapshots are one row a day, by the sandbox (final review, minor 8).
    const disk = rows.filter((r) => r.runId.startsWith(`storage:${ref.container}:`));
    expect(disk).toHaveLength(30);
    expect(disk.reduce((a, r) => a + r.costUsd, 0)).toBeCloseTo(0.4, 2);
    expect(rows.some((r) => r.runId.includes("snap_forged"))).toBe(false);
    const runner = rows.filter((r) => r.runId.startsWith("storage:snap_runner:"));
    expect(runner[0]?.costUsd).toBeGreaterThan(0);
    // The month the cap counts includes it; booking again adds nothing twice.
    const before = l.capMonth("vercel-sandbox").usd;
    expect(before).toBeGreaterThan(0.4);
    // Today's rows are only written again when more is stored than they say.
    expect(await bookStorage({ ledger: l, now: () => NOW }, backend)).toBe(0);
    expect(l.capMonth("vercel-sandbox").usd).toBeCloseTo(before, 6);
  });
});

describe("M6: data transfer is priced by the team's plan", () => {
  it("included on Pro and Hobby, charged on Enterprise, and charged when the plan is unknown", () => {
    expect(vercelTransferGbUsd("pro", "iad1")).toBe(0);
    expect(vercelTransferGbUsd("hobby", "iad1")).toBe(0);
    expect(vercelTransferGbUsd("enterprise", "iad1")).toBe(0.15);
    expect(vercelTransferGbUsd(null, "iad1")).toBeGreaterThan(0);
  });

  it("an Enterprise run's egress costs what the region charges", () => {
    const l = new ComputeLedger({
      db: new ComputeLedgerDb({ home: env.dir }),
      timezone: () => "UTC",
      now: () => Date.parse("2026-11-30T12:00:00Z"),
    });
    const run = {
      runId: "r1",
      backend: "vercel-sandbox" as const,
      sandbox: "ch-x",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      startedAt: Date.parse("2026-11-30T10:00:00Z"),
      endedAt: Date.parse("2026-11-30T11:00:00Z"),
      memoryMb: 2048,
      region: "iad1",
      boundHourlyUsd: 1,
      usage: { activeCpuMs: 0, wallMs: 3_600_000, ingressBytes: 0, egressBytes: 10e9 },
      reportedCostUsd: null,
      created: false,
    };
    const pro = l.rowsFor({ ...run, transferGbUsd: 0 })[0]?.costUsd ?? 0;
    const enterprise = l.rowsFor({ ...run, transferGbUsd: 0.15 })[0]?.costUsd ?? 0;
    expect(enterprise - pro).toBeCloseTo(1.5, 2);
  });
});

describe("the person's git identity in a new sandbox", () => {
  afterEach(() => {
    gitIdentitySeam.read = null;
  });

  it("is set with git config, as arguments, never through a shell", async () => {
    gitIdentitySeam.read = async () => ({
      name: "Ada O'Lovelace; rm -rf /",
      email: "ada@example.com",
    });
    const ref = await env.backend.provision(spec("ident1"), {
      network: restrictedNetwork({ providerHosts: [], extraHosts: [] }),
    });
    const configs = env.fake
      .commandsOf(ref.container)
      .filter((c) => c.cmd === "git")
      .map((c) => c.args);
    expect(configs).toEqual([
      ["config", "--global", "user.name", "Ada O'Lovelace; rm -rf /"],
      ["config", "--global", "user.email", "ada@example.com"],
    ]);
  });

  it("is left to the image's when the person has none", async () => {
    gitIdentitySeam.read = async () => ({ name: null, email: null });
    const ref = await env.backend.provision(spec("ident2"), {
      network: restrictedNetwork({ providerHosts: [], extraHosts: [] }),
    });
    expect(env.fake.commandsOf(ref.container).some((c) => c.cmd === "git")).toBe(false);
  });
});

describe("M8: a new link opens only once the previous one is gone", () => {
  const linked = async (name: string) => {
    // `cat` stays up until killed in the scripted SDK, as a link with its stdin open does.
    const link = env.driver.exec(name, ["cat"]);
    const code = new Promise<number | null>((resolve) => link.onExit(resolve));
    return { link, code };
  };

  it("refuses the new link while the old one can't be killed, then opens it", async () => {
    const { name } = await env.driver.create({
      recordId: "linky",
      sessionId: "11111111-1111-4111-8111-111111111111",
      projectId: "p",
      image: "snap",
      size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU" },
      region: null,
      labels: {},
    });
    const first = await linked(name);
    await waitUntil(() => env.fake.commandsOf(name).length === 1);
    env.fake.failKill = true;
    const second = await linked(name);
    expect(await second.code).toBeNull();
    // Not opened: the old link is still the only one.
    expect(env.fake.commandsOf(name)).toHaveLength(1);
    env.fake.failKill = false;
    const third = await linked(name);
    await waitUntil(() => env.fake.commandsOf(name).length === 2);
    expect(env.fake.commandsOf(name)[0]?.killed).toBe(true);
    first.link.kill();
    third.link.kill();
  });
});
