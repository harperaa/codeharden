import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARDEN_SECURITY_HOLD_TEXT } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { HandoffBook } from "../src/harden/sandboxes/handoff/book";
import { SecurityHolds } from "../src/harden/sandboxes/security-holds";
import {
  PROJECT,
  repoRefs,
  sessionOf,
  settle,
  T0,
  type WatchEnv,
  watched,
} from "./support/ref-watch-env";

/**
 * The fixes' verification, each pinned by its probe: a ref watch record that can't be read
 * failed open (its owed checks lost; N1), a damaged owed check stayed owed for ever without a
 * hold (N1), a window open at a restart was never closed (N9), a hold raised while the holds file
 * was unreadable was dropped at its repair (N2), and a handoffs record that couldn't be opened at
 * all held no session read-only (N11). No network, no real timers.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Already gone.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "harden-verify-"));
  dirs.push(dir);
  return dir;
}

const finding = (sessionId: string) => ({
  sessionId,
  projectId: "proj-1",
  repo: "acme/app",
  reason: "refs_changed" as const,
  check: "after" as const,
  changes: [{ ref: "refs/tags/v9", before: null, after: "f".repeat(40) }],
  detail: null,
});

/** A watch whose holds know it, as the server wires them. */
function wired(dir: string, sessions: Record<string, ReturnType<typeof sessionOf>> = {}) {
  const repo = repoRefs();
  const w = watched(repo, dir, { sessions, projects: { [PROJECT.id]: PROJECT } });
  w.holds.refWatch = w.refs;
  return { repo, w };
}

/** Restart over the same files, the holds wired to the new watch. */
function restarted(w: WatchEnv) {
  const again = w.restart();
  w.holds.refWatch = again;
  return again;
}

describe("N1: the ref watch's record fails closed", () => {
  it("cut off at a restart: kept as it is, every sandbox session held, repaired on this computer only", async () => {
    const dir = folder();
    const { w } = wired(dir);
    const file = join(dir, "ref-watch.json");
    writeFileSync(file, '{"pending": [{"id": "p1", "sessionId": "s1", "before": {');
    const again = restarted(w);
    expect(again.unreadable).toBe(true);
    expect(w.holds.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable);
    expect(w.holds.refusal("any-sandbox-session")).toBe(
      HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable,
    );
    expect(w.holds.view(false)).toMatchObject({ refWatchUnreadable: true, unreadable: false });
    // Never written over while unreadable.
    expect(readFileSync(file, "utf8")).toContain('"p1"');
    expect(() => w.holds.repair(true)).toThrow(
      expect.objectContaining({ code: "this_computer_only" }),
    );
    w.holds.repair(false);
    expect(again.unreadable).toBe(false);
    expect(w.holds.refusal("s1")).toBeNull();
    expect(w.holds.view(false).refWatchUnreadable).toBe(false);
  });

  it("a local session isn't held for it", () => {
    const dir = folder();
    const repo = repoRefs();
    const w = watched(repo, dir, { inSandbox: (id) => id !== "local" });
    writeFileSync(join(dir, "ref-watch.json"), "not json");
    w.holds.refWatch = w.restart();
    expect(w.holds.refusal("local")).toBeNull();
    expect(w.holds.refusal("cloud")).not.toBeNull();
  });

  it("a poisoned owed check (before: null) holds its session and is no longer owed", async () => {
    const dir = folder();
    const { w } = wired(dir, { s1: sessionOf("s1", "codeden/feature") });
    writeFileSync(
      join(dir, "ref-watch.json"),
      JSON.stringify({
        pending: [
          {
            id: "p1",
            sessionId: "s1",
            projectId: "proj-1",
            owner: "acme",
            repo: "app",
            branch: "codeden/feature",
            before: null,
            openedAt: T0 - 60_000,
            closedAt: T0 - 30_000,
            dueAt: T0,
            failures: 0,
          },
        ],
        marks: [],
      }),
    );
    const again = restarted(w);
    expect(again.owed()).toBe(1);
    w.timer.fire();
    await settle();
    expect(again.owed()).toBe(0);
    expect(w.holds.get("s1")).toMatchObject({ reason: "refs_unreadable", check: "late" });
    expect(w.holds.get("s1")?.detail).toMatch(/^The owed check couldn't be run/);
  });

  it("an owed check that names no session holds every sandbox session", async () => {
    const dir = folder();
    const { w } = wired(dir);
    writeFileSync(join(dir, "ref-watch.json"), JSON.stringify({ pending: [null], marks: [] }));
    const again = restarted(w);
    w.timer.fire();
    await settle();
    expect(again.unreadable).toBe(true);
    expect(w.holds.refusal("whoever")).toBe(HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable);
  });
});

describe("B4: a ref watch entry of the wrong shape makes the whole record unreadable", () => {
  const owed = (sessionId: unknown) => ({
    id: "p1",
    sessionId,
    projectId: "proj-1",
    owner: "acme",
    repo: "app",
    branch: "codeden/feature",
    before: {},
    openedAt: T0 - 60_000,
    closedAt: T0 - 30_000,
    dueAt: T0,
    failures: 0,
  });
  const window = { repo: "acme/app", sessionId: "s1", branch: "b", commits: [], openedAt: T0 };

  for (const [label, record] of [
    ["an owed check's sessionId is an object", { pending: [owed({ x: 1 })], marks: [] }],
    ["an owed check's sessionId is empty", { pending: [owed("")], marks: [] }],
    [
      "a push window's sessionId is a number",
      { pending: [], marks: [{ ...window, sessionId: 7, closedAt: T0 }] },
    ],
    [
      "a push window's commits aren't a list",
      { pending: [], marks: [{ ...window, commits: "x", closedAt: T0 }] },
    ],
  ] as const) {
    it(`${label}: no hold on a non-session, every sandbox session held, the file kept`, () => {
      const dir = folder();
      const { w } = wired(dir);
      const file = join(dir, "ref-watch.json");
      const text = JSON.stringify(record);
      writeFileSync(file, text);
      const again = restarted(w);
      expect(again.unreadable).toBe(true);
      expect(again.owed()).toBe(0);
      expect(w.holds.view(false).holds).toEqual([]);
      expect(w.holds.refusal("any-sandbox-session")).toBe(
        HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable,
      );
      expect(readFileSync(file, "utf8")).toBe(text);
    });
  }
});

describe("N9: a window open at a restart is closed out", () => {
  it("its check runs at once, its mark gets an end, and nothing is left owed", async () => {
    const dir = folder();
    const s = sessionOf("s1", "codeden/feature");
    const { repo, w } = wired(dir, { s1: s });
    await w.refs.before({ owner: "acme", repo: "app" }, { branch: "codeden/feature" }, s, PROJECT);
    // The server stops with the window open.
    w.clock.now += 1_000;
    const again = restarted(w);
    const saved = JSON.parse(readFileSync(join(dir, "ref-watch.json"), "utf8")) as {
      marks: { closedAt: number | null }[];
      pending: { closedAt: number | null }[];
    };
    expect(saved.marks.every((m) => m.closedAt !== null)).toBe(true);
    expect(saved.pending.every((p) => p.closedAt !== null)).toBe(true);
    w.timer.fire();
    await settle();
    expect(again.owed()).toBe(0);
    expect(w.holds.view(false).holds).toEqual([]);
    // A tag made while it was down is still caught by a window closed out this way.
    await w.refs.before({ owner: "acme", repo: "app" }, { branch: "codeden/feature" }, s, PROJECT);
    repo.refs.set("refs/tags/while-down", "5".repeat(40));
    const third = restarted(w);
    w.timer.fire();
    await settle();
    expect(third.owed()).toBe(0);
    expect(w.holds.get("s1")).toMatchObject({ reason: "refs_changed" });
  });
});

describe("N2: a hold raised while the holds file is unreadable survives its repair", () => {
  it("is kept in memory, written after the rename, and still holds the session", async () => {
    const dir = folder();
    const file = join(dir, "security-holds.json");
    writeFileSync(file, '{"holds": [');
    const holds = new SecurityHolds({
      file,
      inSandbox: () => true,
      contain: async () => [],
      now: () => T0,
    });
    await holds.hold(finding("s2"));
    holds.repair(false);
    expect(holds.view(false)).toMatchObject({ unreadable: false });
    expect(holds.get("s2")).toMatchObject({ reason: "refs_changed" });
    expect(holds.refusal("s2")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
    expect(holds.refusal("s1")).toBeNull();
    // Written: a restart still holds it.
    const again = new SecurityHolds({
      file,
      inSandbox: () => true,
      contain: async () => [],
      now: () => T0,
    });
    expect(again.get("s2")).toMatchObject({ reason: "refs_changed" });
  });
});

describe("B2: a hold raised while the holds file can't be written outlives a fix by hand", () => {
  const holdsAt = (file: string, inSandbox = () => true) =>
    new SecurityHolds({ file, inSandbox, contain: async () => [], now: () => T0 });
  const unix = process.platform !== "win32" && process.getuid?.() !== 0;

  it.skipIf(!unix)(
    "no permission, a hold, the permission fixed by hand, a restart: still held, nothing lost",
    async () => {
      const dir = folder();
      const file = join(dir, "security-holds.json");
      const first = holdsAt(file);
      await first.hold(finding("s1"));
      chmodSync(file, 0o000);
      const unreadable = holdsAt(file);
      expect(unreadable.view(false).unreadable).toBe(true);
      await unreadable.hold(finding("s2"));
      // The fallback record has it, written whole.
      const pending = JSON.parse(readFileSync(unreadable.pendingFile, "utf8")) as {
        holds: { sessionId: string }[];
      };
      expect(pending.holds.map((h) => h.sessionId)).toEqual(["s2"]);
      chmodSync(file, 0o600);
      const again = holdsAt(file);
      expect(again.view(false).unreadable).toBe(false);
      expect(again.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
      expect(again.refusal("s2")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
      expect(again.refusal("s3")).toBeNull();
      // Merged back into the file, and the fallback is gone.
      const saved = JSON.parse(readFileSync(file, "utf8")) as { holds: { sessionId: string }[] };
      expect(saved.holds.map((h) => h.sessionId).sort()).toEqual(["s1", "s2"]);
      expect(existsSync(again.pendingFile)).toBe(false);
    },
  );

  it.skipIf(!unix)(
    "the permission fixed by hand, then Repair: the readable file is kept, not set aside",
    async () => {
      const dir = folder();
      const file = join(dir, "security-holds.json");
      await holdsAt(file).hold(finding("s1"));
      chmodSync(file, 0o000);
      const holds = holdsAt(file);
      await holds.hold(finding("s2"));
      chmodSync(file, 0o600);
      holds.repair(false);
      expect(holds.view(false).unreadable).toBe(false);
      expect(holds.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
      expect(holds.refusal("s2")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
      expect(readdirSync(dir).filter((n) => n.includes("unreadable-"))).toEqual([]);
      expect(holdsAt(file).get("s1")).toBeDefined();
      expect(holdsAt(file).get("s2")).toBeDefined();
    },
  );

  it.skipIf(!unix)(
    "neither file can be written: every sandbox session stays held until a repair",
    async () => {
      const dir = folder();
      const file = join(dir, "security-holds.json");
      writeFileSync(file, '{"holds": [');
      const holds = holdsAt(file, () => true);
      chmodSync(dir, 0o500);
      await holds.hold(finding("s2"));
      expect(holds.refusal("s2")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
      expect(holds.refusal("other")).toBe(HARDEN_SECURITY_HOLD_TEXT.unreadable);
      chmodSync(dir, 0o700);
      // Repaired on this computer: the cut-off file is set aside, the hold is written.
      holds.repair(false);
      expect(holds.view(false).unreadable).toBe(false);
      expect(holds.refusal("other")).toBeNull();
      expect(holdsAt(file).get("s2")).toBeDefined();
    },
  );

  it("a damaged fallback record holds every sandbox session, and its repair keeps the file", async () => {
    const dir = folder();
    const file = join(dir, "security-holds.json");
    const first = holdsAt(file);
    await first.hold(finding("s1"));
    writeFileSync(first.pendingFile, '{"holds": [{"sessionId"');
    const again = holdsAt(file);
    expect(again.refusal("other")).toBe(HARDEN_SECURITY_HOLD_TEXT.unreadable);
    expect(again.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
    // Never written over while damaged.
    await again.hold(finding("s2"));
    expect(readFileSync(again.pendingFile, "utf8")).toBe('{"holds": [{"sessionId"');
    again.repair(false);
    expect(again.refusal("other")).toBeNull();
    expect(existsSync(again.pendingFile)).toBe(false);
    expect(holdsAt(file).get("s1")).toBeDefined();
    expect(holdsAt(file).get("s2")).toBeDefined();
  });
});

describe("N11: a handoffs record that can't be opened holds every possible handed-off session", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "permission denied: blind, so the book can't name a session but says so",
    () => {
      const dir = folder();
      const file = join(dir, "harden-handoffs.json");
      writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          handoffs: [{ from: "old", to: "new" }],
          starting: [],
        }),
      );
      chmodSync(file, 0o000);
      const book = new HandoffBook(dir);
      expect(book.unreadable).toBe(true);
      expect(book.blind).toBe(true);
      chmodSync(file, 0o600);
    },
  );

  it("a cut-off record that names sessions holds those (not blind)", () => {
    const dir = folder();
    writeFileSync(join(dir, "harden-handoffs.json"), '{"version":1,"handoffs":[{"from":"old"');
    const book = new HandoffBook(dir);
    expect(book.unreadable).toBe(true);
    expect(book.blind).toBe(false);
    expect(book.suspect("old")).toBe(true);
  });
});
