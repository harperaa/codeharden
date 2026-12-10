import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARDEN_RUNNER_LOG_MAX_BYTES, VERCEL_RUNNER_PINS } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { ComputeLedger } from "../src/harden/sandboxes/compute";
import { CreatedBook } from "../src/harden/sandboxes/created-book";
import { agentsLock, prepareScript } from "../src/harden/sandboxes/drivers/vercel/recipe";
import { ComputeLedgerDb } from "../src/harden/sandboxes/ledger-db";
import { readRunnerLog } from "../src/harden/sandboxes/runner-log";
import { bookStorage } from "../src/harden/sandboxes/storage-booking";
import { reclaimAbandoned } from "../src/harden/sandboxes/sweep";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { makeProxyEnv, PROXY_INSTALL, type ProxyEnv } from "./support/vercel-proxy-env";

/**
 * The final review's findings on what C7's fixes left (minor 6, 7 and 8, and the late-create
 * residual), over the scripted SDK: the book of made sandboxes is written whole and an unreadable
 * one never leaves labelled sandboxes unmanaged; a sandbox's snapshot storage is one row a day at
 * the most it held; a create given up on is removed as soon as a listing shows it; the runner log
 * redacts before it cuts.
 */

let env: ProxyEnv | null = null;
afterEach(async () => {
  if (!env) return;
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
  env = null;
});

const spec = (recordId: string) => ({
  recordId,
  sessionId: "44444444-4444-4444-8444-444444444444",
  projectId: "proj-1",
  image: "snap_runner",
  size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU · 2 GB" },
  region: null,
  labels: {
    [SANDBOX_LABELS.install]: PROXY_INSTALL,
    [SANDBOX_LABELS.record]: recordId,
    [SANDBOX_LABELS.session]: "44444444-4444-4444-8444-444444444444",
    [SANDBOX_LABELS.project]: "proj-1",
  },
  network: { mode: "open" as const },
});

describe("minor 7: the book of made sandboxes", () => {
  it("is written whole: no temporary file is left, and it reads back", async () => {
    env = await makeProxyEnv();
    const file = join(env.dir, "harden-sandboxes", "vercel-sandbox-created.json");
    const book = new CreatedBook(file);
    book.add("ch-one");
    book.add("ch-two");
    expect(readdirSync(join(env.dir, "harden-sandboxes"))).toEqual(["vercel-sandbox-created.json"]);
    expect(JSON.parse(readFileSync(file, "utf8")).names).toHaveProperty("ch-two");
    expect(new CreatedBook(file).has("ch-one")).toBe(true);
  });

  it("an unreadable book treats every labelled sandbox as this install's until each is known again", async () => {
    env = await makeProxyEnv();
    const e = env;
    const file = join(e.dir, "harden-sandboxes", "vercel-sandbox-created.json");
    new CreatedBook(file).add(e.name);
    // A second sandbox this server made, then the book is cut off mid-write by something else.
    const second = await e.driver.create(spec("rec-two"));
    writeFileSync(file, '{"names": {"ch-');
    const book = new CreatedBook(file);
    expect(book.unreadableSince).not.toBeNull();
    expect(
      readdirSync(join(e.dir, "harden-sandboxes")).some((f) => f.includes(".unreadable-")),
    ).toBe(true);
    const backend = new CloudExecutionBackend(e.driver, {
      fake: true,
      installId: PROXY_INSTALL,
      created: book,
    });
    // Before this fix, an unreadable book trusted nothing: both ran unmanaged (no stop, no cap).
    expect((await backend.listOwn()).map((s) => s.name).sort()).toEqual(
      [e.name, second.name].sort(),
    );
    expect(book.isSuspect(second.name)).toBe(true);
    // A restart keeps it suspect.
    expect(new CreatedBook(file).unreadableSince).toBe(book.unreadableSince);
    // The server's own records name both: booked again, and the book is sound.
    backend.recordedNames = () => [e.name, second.name];
    await backend.listOwn();
    expect(book.unreadableSince).toBeNull();
    expect(book.has(second.name)).toBe(true);
    // Sound again, a forged label is ignored, as before.
    const forged = await e.driver.create(spec("forged"));
    expect((await backend.listOwn()).map((s) => s.name)).not.toContain(forged.name);
  });

  it("an abandoned name that never showed up is dropped after a week", async () => {
    env = await makeProxyEnv();
    let now = Date.parse("2026-11-01T00:00:00Z");
    const book = new CreatedBook(join(env.dir, "book.json"), undefined, () => now);
    book.abandon("ch-never");
    book.reconcile([], []);
    expect(book.isAbandoned("ch-never")).toBe(true);
    now += 8 * 24 * 3_600_000;
    book.reconcile([], []);
    expect(book.isAbandoned("ch-never")).toBe(false);
  });
});

describe("the late-create residual: a create given up on is removed as soon as it shows up", () => {
  it("the lifecycle's listing removes it, its run booked first, without waiting for the sweep", async () => {
    env = await makeProxyEnv();
    const e = env;
    const book = new CreatedBook(join(e.dir, "book.json"));
    const backend = new CloudExecutionBackend(e.driver, {
      fake: true,
      installId: PROXY_INSTALL,
      created: book,
    });
    const late = await e.driver.create(spec("rec-late"));
    book.abandon(late.name);
    const finished: string[] = [];
    const sandboxes = {
      cloud: { finish: async (_b: unknown, name: string) => void finished.push(name) },
    } as unknown as HardenSandboxService;
    const listed = await backend.listOwn();
    expect(await reclaimAbandoned({ sandboxes }, backend, listed)).toEqual([late.name]);
    expect(finished).toEqual([late.name]);
    expect(await e.driver.get(late.name)).toBeNull();
    expect(book.has(late.name)).toBe(false);
  });
});

describe("minor 8: snapshot storage is one row a sandbox a day, at the most it held", () => {
  const NOW = Date.parse("2026-11-30T12:00:00Z");

  it("a snapshot replaced the same day adds no second day; a smaller reading never lowers it", async () => {
    env = await makeProxyEnv();
    const e = env;
    const book = new CreatedBook(join(e.dir, "book.json"));
    book.add(e.name);
    const backend = new CloudExecutionBackend(e.driver, {
      fake: true,
      installId: PROXY_INSTALL,
      created: book,
    });
    const ledger = new ComputeLedger({
      db: new ComputeLedgerDb({ home: e.dir }),
      timezone: () => "UTC",
      now: () => NOW,
    });
    const snap = (id: string, sizeBytes: number) =>
      e.fake.snapshots.set(id, {
        id,
        sandbox: e.name,
        status: "created",
        sizeBytes,
        expiresAt: null,
        region: "iad1",
        createdAt: Date.parse("2026-11-30T08:00:00Z"),
      });
    const today = () =>
      ledger.db.rows({ backend: "vercel-sandbox" }).filter((r) => r.runId.startsWith("storage:"));
    snap("snap_a", 2e9);
    await bookStorage({ ledger, now: () => NOW }, backend);
    const first = today();
    expect(first).toHaveLength(1);
    // The next stop replaced it (keep the last one): still one row for the day, not two.
    e.fake.snapshots.delete("snap_a");
    snap("snap_b", 2e9);
    await bookStorage({ ledger, now: () => NOW }, backend);
    expect(today()).toHaveLength(1);
    expect(today()[0]?.costUsd).toBeCloseTo(first[0]?.costUsd ?? 0, 6);
    // Smaller later: the day keeps the most it held.
    snap("snap_b", 1e9);
    await bookStorage({ ledger, now: () => NOW }, backend);
    expect(today()[0]?.costUsd).toBeCloseTo(first[0]?.costUsd ?? 0, 6);
    // Two at once (a sandbox keeping two): the day counts both.
    snap("snap_c", 2e9);
    await bookStorage({ ledger, now: () => NOW }, backend);
    expect(today()).toHaveLength(1);
    expect(today()[0]?.costUsd).toBeCloseTo((first[0]?.costUsd ?? 0) * 1.5, 5);
  });
});

describe("the runner image's agent CLIs are pinned whole", () => {
  it("their lockfile holds exactly the pinned versions, every package from the registry with its hash", () => {
    const { manifest, lock } = agentsLock();
    const pins = Object.fromEntries(
      Object.values(VERCEL_RUNNER_PINS).map((spec) => {
        const at = spec.lastIndexOf("@");
        return [spec.slice(0, at), spec.slice(at + 1)];
      }),
    );
    expect((manifest as { dependencies: unknown }).dependencies).toEqual(pins);
    const packages = Object.entries(lock.packages).filter(([path]) => path !== "");
    expect(packages.length).toBeGreaterThan(3);
    for (const [path, entry] of packages) {
      const e = entry as { version: string; resolved?: string; integrity?: string };
      expect(e.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(e.integrity, path).toMatch(/^sha512-/);
      const name = path.slice("node_modules/".length);
      if (pins[name]) expect(e.version).toBe(pins[name]);
    }
  });

  it("the image installs them with npm ci from that lockfile, never by name", () => {
    const script = prepareScript();
    expect(script).toContain("npm ci --omit=dev");
    expect(script).toContain("/agents/package-lock.json");
    expect(script).not.toMatch(/npm install -g/);
    for (const bin of ["claude", "codex", "opencode"]) {
      expect(script).toContain(`/node_modules/.bin/${bin} /usr/local/bin/${bin}`);
    }
  });
});

describe("minor 6: the runner log redacts before it cuts", () => {
  it("a known secret on the edge of the kept tail is redacted whole, not left in part", async () => {
    const secret = "sk-FAKE-known-value-for-the-runner-log-0123456789abcdef";
    // The cut (the newest 128 KiB) falls inside the secret.
    const chunk = `${"x".repeat(2 * HARDEN_RUNNER_LOG_MAX_BYTES)}\nkey=${secret}\n${"y".repeat(
      HARDEN_RUNNER_LOG_MAX_BYTES - 20,
    )}\nend\n`;
    const backend = {
      driver: {
        label: "Scripted",
        capabilities: () => ({ processLogs: true }),
        async *runnerLog() {
          yield chunk;
        },
      },
      listOwn: async () => [{ name: "sbx", state: "running" }],
    };
    const sandboxes = {
      cloud: { backend: async () => backend },
    } as unknown as HardenSandboxService;
    const log = await readRunnerLog(
      { sandboxes, known: async () => [secret], after: () => undefined, now: () => 0 },
      "vercel-sandbox",
      "sbx",
    );
    const text = log.lines.join("\n");
    for (let i = 0; i + 8 <= secret.length; i++) {
      expect(text).not.toContain(secret.slice(i, i + 8));
    }
    expect(log.redacted).toBeGreaterThanOrEqual(1);
    expect(log.truncated).toBe(true);
  });
});
