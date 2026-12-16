import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenKeepsWorktree, hardenKeepWorktreeSettings } from "../src/harden/worktree-cleanup";
import { cleanupDue } from "../src/services/sessions/worktree-cleanup";
import { SettingsStore } from "../src/settings-store";
import { sampleSession } from "./helpers";

/**
 * CodeHarden's worktree cleanup rules (`docs/harden/UPSTREAM-DEVIATIONS.md`): an upgrade keeps
 * the user's cleanup settings, and the automatic sweep keeps the worktree of a session whose pull
 * request is open. These hold with and without upstream's cleanup policy in the settings.
 */
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-worktree-guard-"));
  file = join(dir, "settings.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const store = (stored: unknown) => {
  writeFileSync(file, JSON.stringify(stored));
  return new SettingsStore(file).get().worktrees;
};
const onDisk = () => JSON.parse(readFileSync(file, "utf8")) as { worktrees?: unknown };

describe("an upgrade keeps the user's worktree cleanup settings", () => {
  it("keeps cleanup off and the user's number of days", () => {
    expect(store({ worktrees: { cleanup: false, afterDays: 30 } })).toMatchObject({
      cleanup: false,
      afterDays: 30,
    });
    expect(onDisk().worktrees).toMatchObject({ cleanup: false, afterDays: 30 });
    // And again at the next start.
    expect(new SettingsStore(file).get().worktrees).toMatchObject({
      cleanup: false,
      afterDays: 30,
    });
  });

  it("keeps what was in effect when the file left a value out (on, 7 days)", () => {
    expect(store({ worktrees: {} })).toMatchObject({ cleanup: true, afterDays: 7 });
    expect(store({ worktrees: { cleanup: false } })).toMatchObject({
      cleanup: false,
      afterDays: 7,
    });
    expect(store({ worktrees: { afterDays: 3 } })).toMatchObject({ cleanup: true, afterDays: 3 });
    expect(store({ autonomy: {} })).toMatchObject({ cleanup: true, afterDays: 7 });
  });

  it("leaves the rest of the file alone", () => {
    store({ worktrees: { cleanup: false, afterDays: 2 }, appearance: { theme: "light" } });
    expect(onDisk()).toMatchObject({ appearance: { theme: "light" } });
  });

  it("changes nothing in a file the cleanup policy already wrote", () => {
    const current = defaultSettings().worktrees as Record<string, unknown>;
    if (!("policy" in current)) return; // Upstream has no cleanup policy yet: nothing to keep.
    const stored = { worktrees: { ...current, cleanup: true, afterDays: 1 } };
    writeFileSync(file, JSON.stringify(stored));
    const before = readFileSync(file, "utf8");
    expect(new SettingsStore(file).get().worktrees).toMatchObject({ cleanup: true, afterDays: 1 });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("starts a new install from the schema's defaults", () => {
    expect(new SettingsStore(file).get().worktrees).toEqual(defaultSettings().worktrees);
  });

  it("leaves an unreadable file to the store's own reset", () => {
    writeFileSync(file, "{ not json");
    expect(new SettingsStore(file).reset).not.toBeNull();
  });

  it("leaves a file the schema refuses exactly as it is, for the store's copy of it", () => {
    const original = JSON.stringify({
      appearance: { theme: "purple" },
      worktrees: { cleanup: false },
    });
    writeFileSync(file, original);
    hardenKeepWorktreeSettings(file);
    expect(readFileSync(file, "utf8")).toBe(original);
  });
});

describe("the sweep keeps the worktree of an open pull request", () => {
  const now = new Date("2026-12-16T12:00:00.000Z");
  const old = "2026-09-01T00:00:00.000Z";
  const settings = { ...defaultSettings().worktrees, cleanup: true, afterDays: 7 };
  const pr = { number: 1, url: "https://github.com/acme/app/pull/1" };
  const idle: Session = {
    ...sampleSession,
    projectId: "p1",
    scope: { projectId: "p1" },
    status: "stopped",
    worktreePath: "/wt/app/s1",
    branch: "codeden/s1",
    updatedAt: old,
  };

  it("keeps it however long the session has been idle", () => {
    expect(cleanupDue(idle, now, settings)).toBe(true);
    for (const state of ["open", "draft"] as const) {
      expect(hardenKeepsWorktree({ ...idle, pr: { ...pr, state } })).toBe(true);
      expect(cleanupDue({ ...idle, pr: { ...pr, state } }, now, settings)).toBe(false);
    }
  });

  it("still removes it once the pull request is merged or closed, or the session archived", () => {
    for (const state of ["merged", "closed"] as const) {
      expect(cleanupDue({ ...idle, pr: { ...pr, state } }, now, settings)).toBe(true);
    }
    const archived = { ...idle, archivedAt: old, pr: { ...pr, state: "open" as const } };
    expect(hardenKeepsWorktree(archived)).toBe(false);
    expect(cleanupDue(archived, now, settings)).toBe(true);
  });
});
