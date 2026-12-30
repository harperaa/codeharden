import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client";
import {
  appliedMigrations,
  branchMigrations,
  compareMigrations,
  keptDbKind,
  keptMigrations,
} from "../src/harden/prod-preview/compat";
import { copyDatabase, diskRefusal } from "../src/harden/prod-preview/copy-db";
import { copyHome, copyRefusal } from "../src/harden/prod-preview/copy-home";
import {
  prodPreviewHome,
  prodPreviewHomeRefusal,
  prodPreviewRoot,
  REMOVING_PREFIX,
  removeBuild,
  removeHome,
} from "../src/harden/prod-preview/home";
import { sweepLeftovers } from "../src/harden/prod-preview/leftovers";
import type { Exec } from "../src/services/exec";

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "prod-preview-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha = (file: string) =>
  existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null;

const NOW = "2026-12-01T10:00:00.000Z";

/** A real database at the current schema, with a project, a session, an automation and a PR. */
function seed(home: string) {
  mkdirSync(home, { recursive: true });
  const database = openDatabase(join(home, "codeden.db"));
  const c = database.client;
  c.prepare(
    "INSERT INTO projects (id, kind, name, slug, path, autonomy_mode, created_at, updated_at) VALUES ('p1','local','Web','web','/real/web','software_factory',?,?)",
  ).run(NOW, NOW);
  c.prepare(
    "INSERT INTO projects (id, kind, name, slug, path, created_at, updated_at, archived_at) VALUES ('p2','local','Old','old','/real/old',?,?,?)",
  ).run(NOW, NOW, NOW);
  c.prepare(
    "INSERT INTO automation_schedules (automation_id, project_id, next_run_at, paused, updated_at) VALUES ('a1','p1',?,0,?)",
  ).run(NOW, NOW);
  c.prepare("INSERT INTO events (session_id, type, payload, ts) VALUES (NULL, 'x', '{}', ?)").run(
    NOW,
  );
  return database;
}

describe("migrations compared with a branch", () => {
  const m = (...names: string[]) => names.map((name) => ({ name, hash: `hash-of-${name}` }));

  it("says same, ahead, behind, forked and unknown", () => {
    expect(compareMigrations(m("a", "b"), m("a", "b")).result).toBe("same");
    const ahead = compareMigrations(m("a"), m("a", "b", "c"));
    expect(ahead).toMatchObject({ result: "ahead", newer: 2 });
    expect(ahead.message).toMatch(/your database is untouched/);
    expect(compareMigrations(m("a", "b"), m("a")).result).toBe("behind");
    expect(compareMigrations(m("a", "b"), m("a", "c")).result).toBe("forked");
    expect(compareMigrations(null, m("a")).result).toBe("unknown");
    expect(compareMigrations(m("a"), []).result).toBe("unknown");
  });

  it("calls a migration the branch edited under the same name forked, never same or ahead", () => {
    const edited = [{ name: "b", hash: "edited" }];
    const same = compareMigrations(m("a", "b"), [...m("a"), ...edited]);
    expect(same.result).toBe("forked");
    expect(same.message).toMatch(/changed the database migration b/);
    expect(compareMigrations(m("a", "b"), [...m("a"), ...edited, ...m("c")]).result).toBe("forked");
  });

  it("reads a real database's applied migrations and this checkout's folders alike", () => {
    const home = temp();
    seed(home).close();
    const repo = join(import.meta.dirname, "../../..");
    const applied = appliedMigrations(join(home, "codeden.db"));
    expect(applied?.length).toBeGreaterThan(10);
    expect(compareMigrations(applied, branchMigrations(repo)).result).toBe("same");
    expect(appliedMigrations(join(home, "missing.db"))).toBeNull();
  });

  it("reads a kept home's database in a worker, and only a plain file", async () => {
    const home = temp();
    seed(home).close();
    const db = join(home, "codeden.db");
    expect(keptDbKind(db)).toBe("file");
    expect(await keptMigrations(db)).toEqual(appliedMigrations(db));
    expect(keptDbKind(join(home, "missing.db"))).toBe("absent");
    const link = join(temp(), "codeden.db");
    symlinkSync(db, link);
    expect(keptDbKind(link)).toBe("other");
    expect(await keptMigrations(link)).toBeNull();
    writeFileSync(join(home, "broken.db"), "not a database");
    expect(await keptMigrations(join(home, "broken.db"))).toBeNull();
  });
});

describe("the database copy", () => {
  it("snapshots a live database in a worker without writing to it, and keeps only what is safe", async () => {
    const home = temp();
    const live = seed(home);
    // The installed server keeps it open (WAL) while the copy is taken.
    const before = [sha(join(home, "codeden.db")), sha(join(home, "codeden.db-wal"))];
    const copy = join(temp(), "codeden.db");
    const result = await copyDatabase({
      source: join(home, "codeden.db"),
      target: copy,
      now: NOW,
      placements: {
        p1: { path: "/clones/web", archive: false },
        p2: { path: "/none", archive: true },
      },
      missingPrefix: "/missing/",
    });
    expect([sha(join(home, "codeden.db")), sha(join(home, "codeden.db-wal"))]).toEqual(before);
    // The original is as it was.
    const original = live.client
      .prepare("SELECT path, autonomy_mode FROM projects WHERE id='p1'")
      .get();
    expect(original).toMatchObject({ path: "/real/web", autonomy_mode: "software_factory" });
    expect(live.client.prepare("SELECT COUNT(*) AS n FROM events").get()?.n).toBe(1);
    live.close();

    expect(result.projects).toBe(2);
    expect(result.emptied).toContain("events");
    expect(result.emptied).toContain("sessions");
    expect(result.emptied).not.toContain("projects");
    const db = new DatabaseSync(copy, { readOnly: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM events").get()?.n).toBe(0);
    expect(
      db.prepare("SELECT path, autonomy_mode, archived_at FROM projects WHERE id='p1'").get(),
    ).toMatchObject({
      path: "/clones/web",
      autonomy_mode: "manual",
      archived_at: null,
    });
    expect(db.prepare("SELECT path, archived_at FROM projects WHERE id='p2'").get()).toMatchObject({
      path: "/none",
      archived_at: NOW,
    });
    expect(db.prepare("SELECT paused, next_run_at FROM automation_schedules").get()).toMatchObject({
      paused: 1,
      next_run_at: null,
    });
    const switches = db
      .prepare("SELECT project_id, enabled FROM automation_projects ORDER BY project_id")
      .all();
    expect(switches).toEqual([
      { project_id: "p1", enabled: 0 },
      { project_id: "p2", enabled: 0 },
    ]);
    db.close();
  });

  it("refuses to write over an existing file", async () => {
    const home = temp();
    seed(home).close();
    const copy = join(temp(), "codeden.db");
    writeFileSync(copy, "x");
    await expect(
      copyDatabase({
        source: join(home, "codeden.db"),
        target: copy,
        now: NOW,
        placements: {},
        missingPrefix: "/missing/",
      }),
    ).rejects.toThrow(/exists/);
  });

  it("asks for twice the database and a margin free on the disk", () => {
    const home = temp();
    seed(home).close();
    const db = join(home, "codeden.db");
    const MB = 1024 * 1024;
    expect(diskRefusal(db, home, () => 10_000 * MB)).toBeNull();
    expect(diskRefusal(db, home, () => 100 * MB)).toMatch(/needs about \d+ MB free/);
  });
});

describe("a copied home", () => {
  function scriptedGit(calls: string[][]): Exec {
    return async (command, args) => {
      calls.push([command, ...args]);
      // `origin` is read as written: no insteadOf, no includes.
      const url = args.includes("remote.origin.url") ? "git@github.com:me/web.git\n" : "";
      return { code: 0, stdout: url, stderr: "", notFound: false, timedOut: false, path: command };
    };
  }

  function installed() {
    const from = temp();
    seed(from).close();
    // A project folder that exists: p1 is a git repository there.
    const project = join(temp(), "web");
    mkdirSync(project);
    const db = new DatabaseSync(join(from, "codeden.db"));
    db.prepare("UPDATE projects SET path = ? WHERE id = 'p1'").run(project);
    db.close();
    writeFileSync(join(from, "settings.json"), JSON.stringify({}));
    writeFileSync(
      join(from, "harden-sandboxes.json"),
      JSON.stringify({
        defaultBackend: "local",
        backends: {},
        projects: {},
        snapshots: {
          "vercel-sandbox": [
            {
              image: "snap_real",
              region: "iad1",
              version: "0.7.10",
              digest: "d".repeat(64),
              createdAt: NOW,
              sizeBytes: 1,
            },
          ],
        },
      }),
    );
    writeFileSync(join(from, "harden-sandbox-sign-in.json"), "{}");
    writeFileSync(join(from, "install-id"), "abcdefabcdef\n");
    writeFileSync(join(from, "install-token"), "secret-token\n");
    writeFileSync(join(from, "remote-access.json"), "{}");
    writeFileSync(join(from, "dev-preview.json"), "{}");
    mkdirSync(join(from, "agent-config"));
    writeFileSync(join(from, "agent-config", "disabled-hooks.json"), "[]");
    return { from, project };
  }

  it("clones projects, copies settings and leaves the installed instance's own files out", async () => {
    const { from } = installed();
    const previewDir = join(temp(), "s1");
    const to = join(previewDir, "home");
    mkdirSync(to, { recursive: true });
    const calls: string[][] = [];
    const sums = [sha(join(from, "codeden.db")), sha(join(from, "harden-sandboxes.json"))];
    const result = await copyHome({
      from,
      to,
      projectsDir: join(previewDir, "projects"),
      credentials: false,
      exec: scriptedGit(calls),
      now: () => new Date(NOW),
      progress: () => {},
    });
    expect([sha(join(from, "codeden.db")), sha(join(from, "harden-sandboxes.json"))]).toEqual(sums);
    expect(result).toMatchObject({ projects: 2, cloned: 1 });
    // The clone's origin is the project's own remote, not your checkout.
    expect(calls.some((c) => c.includes("clone"))).toBe(true);
    expect(
      calls.some((c) => c.includes("set-url") && c.includes("git@github.com:me/web.git")),
    ).toBe(true);
    const db = new DatabaseSync(join(to, "codeden.db"), { readOnly: true });
    expect(db.prepare("SELECT path FROM projects WHERE id='p1'").get()?.path).toBe(
      join(previewDir, "projects", "web"),
    );
    db.close();
    const sandboxes = JSON.parse(readFileSync(join(to, "harden-sandboxes.json"), "utf8"));
    expect(sandboxes.snapshots).toEqual({});
    expect(existsSync(join(to, "settings.json"))).toBe(true);
    expect(existsSync(join(to, "agent-config", "disabled-hooks.json"))).toBe(true);
    for (const name of [
      "install-id",
      "install-token",
      "remote-access.json",
      "dev-preview.json",
      "harden-sandbox-sign-in.json",
    ]) {
      expect(existsSync(join(to, name)), name).toBe(false);
    }
  });

  it("copies the sign-in file only with the credentials tick", async () => {
    const { from } = installed();
    const to = join(temp(), "s1", "home");
    mkdirSync(to, { recursive: true });
    await copyHome({
      from,
      to,
      projectsDir: join(to, "..", "projects"),
      credentials: true,
      exec: scriptedGit([]),
      now: () => new Date(NOW),
      progress: () => {},
    });
    expect(existsSync(join(to, "harden-sandbox-sign-in.json"))).toBe(true);
  });

  it("is refused when this build can't read the installed settings", () => {
    const { from } = installed();
    expect(copyRefusal(from)).toBeNull();
    writeFileSync(join(from, "harden-sandboxes.json"), JSON.stringify({ backends: 7 }));
    expect(copyRefusal(from)).toMatch(/Sandboxes settings/);
    // A file that isn't JSON at all is refused too, not taken as missing.
    writeFileSync(join(from, "settings.json"), "{not json");
    expect(copyRefusal(from)).toMatch(/settings\.json can't be read/);
  });
});

describe("what a crash left behind", () => {
  function leftover(appHome: string, credentials: boolean) {
    const dir = prodPreviewHome(appHome, "s1");
    mkdirSync(join(dir, "home"), { recursive: true });
    writeFileSync(
      join(dir, "prod-preview.json"),
      JSON.stringify({ mode: "copy", credentials, at: NOW }),
    );
    writeFileSync(join(dir, "home", "server.json"), JSON.stringify({ pid: 4242, port: 43300 }));
    writeFileSync(join(dir, "home", "install-token"), "t\n");
    return dir;
  }
  const fetchOk = (async () => Response.json({ ok: true })) as typeof fetch;

  it("asks a live one to stop, and removes a credentials home only once it has ended", async () => {
    const appHome = join(temp(), ".codeharden");
    const dir = leftover(appHome, true);
    let alive = true;
    const calls: string[] = [];
    const fetch = (async (url: string) => {
      calls.push(String(url));
      alive = false;
      return Response.json({ ok: true });
    }) as unknown as typeof globalThis.fetch;
    const result = await sweepLeftovers({
      appHome,
      alive: () => alive,
      fetch,
      sleep: async () => {},
    });
    expect(calls).toEqual(["http://127.0.0.1:43300/api/shutdown"]);
    expect(result).toEqual({ stopped: 1, removed: 1 });
    expect(existsSync(dir)).toBe(false);
  });

  it("keeps a credentials home while its server still runs", async () => {
    const appHome = join(temp(), ".codeharden");
    const dir = leftover(appHome, true);
    const result = await sweepLeftovers({
      appHome,
      alive: () => true,
      fetch: fetchOk,
      sleep: async () => {},
      waitMs: 500,
    });
    expect(result.removed).toBe(0);
    expect(existsSync(join(dir, "home", "install-token"))).toBe(true);
  });

  it("keeps any other home for reuse", async () => {
    const appHome = join(temp(), ".codeharden");
    const dir = leftover(appHome, false);
    await sweepLeftovers({ appHome, alive: () => false, fetch: fetchOk, sleep: async () => {} });
    expect(existsSync(dir)).toBe(true);
  });

  it("removes a home kept from a copy while a copy isn't available, and keeps an empty one", async () => {
    const appHome = join(temp(), ".codeharden");
    const copied = leftover(appHome, false);
    const empty = prodPreviewHome(appHome, "s2");
    mkdirSync(join(empty, "home"), { recursive: true });
    writeFileSync(
      join(empty, "prod-preview.json"),
      JSON.stringify({ mode: "empty", credentials: false, at: NOW }),
    );
    const result = await sweepLeftovers({
      appHome,
      alive: () => false,
      fetch: fetchOk,
      sleep: async () => {},
      copyAvailable: false,
    });
    expect(result.removed).toBe(1);
    expect(existsSync(copied)).toBe(false);
    expect(existsSync(empty)).toBe(true);
  });
});

describe("a preview's home", () => {
  it("sits in a folder of its own inside the app's home, where the guard covers it", () => {
    const user = temp();
    const appHome = join(user, ".codeharden");
    expect(prodPreviewRoot(appHome)).toBe(join(appHome, "harden-prod-previews"));
    const home = prodPreviewHome(appHome, "s1");
    expect(prodPreviewHomeRefusal({ home, appHome, userHome: user })).toBeNull();
    // Anywhere else is refused: the app's home itself, one of its folders, a real home.
    for (const other of [appHome, join(appHome, "wt"), join(user, ".codeden"), user]) {
      expect(
        prodPreviewHomeRefusal({ home: other, appHome, userHome: user }),
        other,
      ).not.toBeNull();
    }
    expect(() => prodPreviewHome(appHome, "../x")).toThrow();
  });

  it("isn't used, swept or removed through a link planted where the previews' folder goes", async () => {
    const user = temp();
    const appHome = join(user, ".codeharden");
    mkdirSync(appHome, { recursive: true });
    const elsewhere = temp();
    mkdirSync(join(elsewhere, "s1", "home"), { recursive: true });
    writeFileSync(
      join(elsewhere, "s1", "prod-preview.json"),
      JSON.stringify({ mode: "empty", credentials: true, at: NOW }),
    );
    symlinkSync(elsewhere, prodPreviewRoot(appHome));
    const home = prodPreviewHome(appHome, "s1");
    expect(prodPreviewHomeRefusal({ home, appHome, userHome: user })).toMatch(
      /isn't a folder the app made/,
    );
    await expect(removeHome(home)).rejects.toThrow(/isn't a folder the app made/);
    const result = await sweepLeftovers({
      appHome,
      alive: () => false,
      fetch: (async () => Response.json({ ok: true })) as typeof fetch,
      sleep: async () => {},
    });
    expect(result).toEqual({ stopped: 0, removed: 0 });
    expect(existsSync(join(elsewhere, "s1", "home"))).toBe(true);
  });

  it("removes only a preview's own folder", async () => {
    const user = temp();
    const appHome = join(user, ".codeharden");
    const dir = prodPreviewHome(appHome, "s1");
    mkdirSync(join(dir, "home"), { recursive: true });
    await removeHome(dir);
    expect(existsSync(dir)).toBe(false);
    mkdirSync(appHome, { recursive: true });
    await expect(removeHome(appHome)).rejects.toThrow(/Not a prod preview/);
    expect(existsSync(appHome)).toBe(true);
  });

  it("is gone from its path at once, deleted without holding up the server, links not followed", async () => {
    const appHome = join(temp(), ".codeharden");
    const dir = prodPreviewHome(appHome, "s1");
    const build = join(dir, "build");
    mkdirSync(join(build, "node_modules", "a"), { recursive: true });
    mkdirSync(join(dir, "home"), { recursive: true });
    const outside = temp();
    writeFileSync(join(outside, "keep.txt"), "mine");
    symlinkSync(outside, join(build, "node_modules", "link"));
    // The build folder first: moved aside before the call returns, so a start never sees it half
    // removed; deleted by the time it resolves.
    const buildGone = removeBuild(dir);
    expect(existsSync(build)).toBe(false);
    await buildGone;
    expect(readdirSync(dir)).toEqual(["home"]);
    const removing = removeHome(dir);
    expect(existsSync(dir)).toBe(false);
    await removing;
    expect(readdirSync(prodPreviewRoot(appHome))).toEqual([]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("mine");
  });

  it("finishes at the next sweep what a removal moved aside and didn't delete", async () => {
    const appHome = join(temp(), ".codeharden");
    const root = prodPreviewRoot(appHome);
    mkdirSync(join(root, `${REMOVING_PREFIX}s1-abc`, "home"), { recursive: true });
    mkdirSync(join(root, "s2", `${REMOVING_PREFIX}build-abc`, "node_modules"), { recursive: true });
    mkdirSync(join(root, "s2", "home"), { recursive: true });
    await sweepLeftovers({
      appHome,
      alive: () => false,
      fetch: (async () => Response.json({ ok: true })) as typeof fetch,
      sleep: async () => {},
    });
    expect(readdirSync(root)).toEqual(["s2"]);
    expect(readdirSync(join(root, "s2"))).toEqual(["home"]);
  });

  // A folder whose permissions forbid deleting what is in it; root may delete it anyway.
  it.skipIf(process.getuid?.() === 0)(
    "goes on past one it can't delete, logs it, and deletes the rest",
    async () => {
      const appHome = join(temp(), ".codeharden");
      const root = prodPreviewRoot(appHome);
      const locked = join(root, "s1", `${REMOVING_PREFIX}build-abc`, "locked");
      mkdirSync(locked, { recursive: true });
      writeFileSync(join(locked, "file"), "x");
      chmodSync(locked, 0o500);
      mkdirSync(join(root, "s1", "home"), { recursive: true });
      mkdirSync(join(root, "s2", `${REMOVING_PREFIX}build-def`), { recursive: true });
      mkdirSync(join(root, "s2", "home"), { recursive: true });
      mkdirSync(join(root, `${REMOVING_PREFIX}s3-ghi`), { recursive: true });
      const logged: string[] = [];
      try {
        await sweepLeftovers({
          appHome,
          alive: () => false,
          fetch: (async () => Response.json({ ok: true })) as typeof fetch,
          sleep: async () => {},
          log: (line) => logged.push(line),
        });
        expect(logged.some((line) => line.includes(`${REMOVING_PREFIX}build-abc`))).toBe(true);
        expect(readdirSync(join(root, "s2"))).toEqual(["home"]);
        expect(readdirSync(root).sort()).toEqual(["s1", "s2"]);
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );
});
