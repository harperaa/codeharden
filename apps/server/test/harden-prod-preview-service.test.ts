import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import {
  copyFileSync,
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
import {
  HARDEN_PROD_PREVIEW_MARKER,
  HARDEN_PROD_PREVIEW_MARKER_FILE,
  HARDEN_WORKSPACE_PACKAGE,
  type Session,
} from "@codeden/contracts";
import type { PreviewExit, PreviewProcess, SpawnSpec } from "@codeden/providers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/db/client";
import { branchMigrations } from "../src/harden/prod-preview/compat";
import type { ConfirmRequest } from "../src/harden/prod-preview/confirm";
import type { GroupExec } from "../src/harden/prod-preview/group-exec";
import { buildDir, dataDir, noteHome, prodPreviewHome } from "../src/harden/prod-preview/home";
import { PREVIEW_PROJECTS_FILE } from "../src/harden/prod-preview/instance";
import { type ProdPreviewDeps, ProdPreviewService } from "../src/harden/prod-preview/service";
import type { ExecResult } from "../src/services/exec";

const HEAD = "c".repeat(40);
const BASE = "b".repeat(40);
const REPO_URL = "https://github.com/acme/app.git";
/** The project's GitHub repository as the app recorded it. */
const GITHUB = { owner: "acme", repo: "app", remoteUrl: REPO_URL, defaultBranch: "harden" };
const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "prod-preview-svc-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A worktree that looks like a checkout of this app's workspace, with the marker. */
function worktree(): string {
  const dir = temp();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: HARDEN_WORKSPACE_PACKAGE }));
  mkdirSync(join(dir, "apps", "cli"), { recursive: true });
  writeFileSync(join(dir, "apps", "cli", "package.json"), "{}");
  mkdirSync(join(dir, "packages", "contracts", "src"), { recursive: true });
  writeFileSync(join(dir, HARDEN_PROD_PREVIEW_MARKER_FILE), `${HARDEN_PROD_PREVIEW_MARKER}\n`);
  mkdirSync(join(dir, "apps", "server", "drizzle", "0001_first"), { recursive: true });
  writeFileSync(join(dir, "apps", "server", "drizzle", "0001_first", "migration.sql"), "");
  return dir;
}

const result = (stdout: string, code: number | null = 0): ExecResult => ({
  code,
  stdout,
  stderr: "",
  notFound: false,
  timedOut: false,
  path: "/usr/bin/git",
});

/**
 * Git over the fixture: the "commit" is the worktree's files as they were (listed by `ls-tree`,
 * read by `cat-file`), the head is `HEAD`, the recorded repository's default branch `harden` is at
 * `BASE`, `diff` answers `changed`; every call is kept, with the folder it ran in.
 */
function fakeGit(
  wt: () => string,
  opts: {
    changed?: string[];
    head?: () => string;
    /** Commits before the base branch's (`merge-base --is-ancestor`). */
    ancestors?: string[];
    /** Paths the commit holds as symbolic links. */
    symlinks?: string[];
    /** What the worktree's `origin` says (default: the recorded repository). */
    origin?: string;
    /** Calls that never end by themselves (a blocked `upload-pack`): only their cancel ends them. */
    blocks?: (args: string[]) => boolean;
    /** What `git --version` says (default: a version new enough). */
    version?: string;
  } = {},
) {
  const calls: string[][] = [];
  const envs: NodeJS.ProcessEnv[] = [];
  /** The blocked calls, as they started, and those a cancel ended. */
  const blocked: string[][] = [];
  const cancelled: string[][] = [];
  /** What each `cat-file --batch` was given on standard input. */
  const batches: string[] = [];
  /** Lets the blocked calls go on as usual. */
  const releases: Array<() => void> = [];
  const release = () => {
    for (const done of releases.splice(0)) done();
  };
  const blobPaths = new Map<string, string>();
  /** A file's id in the fake: the hash of its path, remembered so `cat-file` can read it. */
  const blobId = (path: string) => {
    const id = createHash("sha1").update(path).digest("hex");
    blobPaths.set(id, path);
    return id;
  };
  const exec: GroupExec = async (_command, args, options) => {
    calls.push(args);
    envs.push(options?.env ?? {});
    if (opts.blocks?.(args)) {
      blocked.push(args);
      const signal = options?.signal;
      // Ended by its cancel, or let go by the test (`release`); the other is taken back.
      await new Promise<void>((resolve) => {
        const done = () => {
          signal?.removeEventListener("abort", done);
          resolve();
        };
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", done, { once: true });
        releases.push(done);
      });
      if (signal?.aborted) {
        cancelled.push(args);
        return result("cancelled", null);
      }
    }
    const head = opts.head?.() ?? HEAD;
    if (args[0] === "--version") return result(`${opts.version ?? "git version 2.50.1"}\n`);
    if (args.includes("merge-base")) {
      if (!args.includes("--is-ancestor")) return result(`${BASE}\n`);
      const pinned = String(args.at(-2)).replace("^{commit}", "");
      return result("", (opts.ancestors ?? []).includes(pinned) ? 0 : 1);
    }
    // The files a check reads: listed with their ids, then read by their ids in one batch.
    if (args.includes("ls-tree") && args.includes("--full-tree")) {
      const sha = String(args[args.indexOf("--end-of-options") + 1]);
      if (sha !== head && sha !== HEAD) return result("", 128);
      const entry = (p: string) => `100644 blob ${blobId(p)}\t${p}\0`;
      if (args.includes("apps/server/drizzle")) {
        const root = join(wt(), "apps", "server", "drizzle");
        const names = existsSync(root) ? readdirSync(root) : [];
        return result(names.map((n) => entry(`apps/server/drizzle/${n}/migration.sql`)).join(""));
      }
      const paths = args
        .filter((a) => a.startsWith(":(literal)"))
        .map((a) => a.slice(":(literal)".length));
      return result(
        paths
          .filter((p) => existsSync(join(wt(), p)))
          .map(entry)
          .join(""),
      );
    }
    if (args.includes("cat-file") && args.includes("--batch")) {
      batches.push(options?.input ?? "");
      const parts: Buffer[] = [];
      for (const id of (options?.input ?? "").split("\n").filter(Boolean)) {
        try {
          const bytes = readFileSync(join(wt(), blobPaths.get(id) ?? "\0"));
          parts.push(Buffer.from(`${id} blob ${bytes.length}\n`), bytes, Buffer.from("\n"));
        } catch {
          parts.push(Buffer.from(`${id} missing\n`));
        }
      }
      // As `groupExec` decodes it: byte for byte when asked (`latin1`), else as UTF-8.
      return result(Buffer.concat(parts).toString(options?.stdoutEncoding ?? "utf8"));
    }
    if (args.includes("cat-file") && args.includes("-t")) return result("commit\n");
    if (args.includes("ls-tree") && args.includes("-z")) {
      return result(
        (opts.symlinks ?? []).map((p) => `120000 blob ${"e".repeat(40)}\t${p}\0`).join(""),
      );
    }
    if (args.includes("remote.origin.url")) return result(`${opts.origin ?? REPO_URL}\n`);
    if (args.includes("ls-remote")) {
      // The recorded repository on GitHub, or the worktree (listed as a place objects come from).
      return args.includes(REPO_URL)
        ? result(`ref: refs/heads/harden\tHEAD\n${BASE}\tHEAD\n`)
        : result(`ref: refs/heads/codeden/feature\tHEAD\n${head}\tHEAD\n`);
    }
    if (args.includes("rev-parse")) return result(`${head}\n`);
    if (args.includes("diff-tree")) {
      return result((opts.changed ?? []).map((n) => `${n}\0`).join(""));
    }
    return result("");
  };
  return { exec, calls, envs, blocked, cancelled, batches, release };
}

/** Scripted processes: install and build end at once (`buildCode`), start runs until stopped. */
function scripted(opts: { buildCode?: number } = {}) {
  const spawned: SpawnSpec[] = [];
  let serverEnd: ((exit: PreviewExit) => void) | null = null;
  const spawn = (spec: SpawnSpec): PreviewProcess => {
    spawned.push(spec);
    let end: (exit: PreviewExit) => void = () => {};
    const exited = new Promise<PreviewExit>((resolve) => {
      end = resolve;
    });
    if (spec.command.includes("--port")) {
      // The built app makes its home's install token as it starts.
      const home = /--home '([^']+)'/.exec(spec.command)?.[1] ?? "";
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "install-token"), "preview-token\n");
      serverEnd = end;
    } else {
      const code = spec.command === "pnpm build" ? (opts.buildCode ?? 0) : 0;
      spec.onOutput(`${spec.command} output\n`);
      queueMicrotask(() => end({ code, signal: null }));
    }
    return {
      pid: 1000 + spawned.length,
      started: null,
      exited,
      async stop() {
        end({ code: null, signal: "SIGTERM" });
      },
      killNow() {},
    };
  };
  const requests: Array<{ url: string; auth: string | null }> = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/api/health")) {
      return Response.json({
        ok: true,
        name: "codeden",
        version: "0.7.10",
        hardenVersion: "2026.1201.1000",
        uptimeSec: 1,
      });
    }
    // The copy read back: the settings it was given.
    if (url.endsWith("/api/settings")) return Response.json({});
    if (url.endsWith("/api/shutdown")) {
      serverEnd?.({ code: 0, signal: null });
      return Response.json({ ok: true });
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
  return { spawn, spawned, fetch, requests };
}

const ENV = {
  PATH: "/usr/bin",
  HOME: "/Users/me",
  GH_TOKEN: "user-token",
  AWS_SECRET_ACCESS_KEY: "aws",
  NPM_TOKEN: "npm",
  SSH_AUTH_SOCK: "/tmp/agent.sock",
  CODEDEN_HOME: "/elsewhere",
};

function setup(
  options: Partial<Omit<ProdPreviewDeps, "session">> & {
    session?: Partial<Session>;
    buildCode?: number;
    changed?: string[];
    ancestors?: string[];
    symlinks?: string[];
    origin?: string;
    blocks?: (args: string[]) => boolean;
    version?: string;
    credentialsOption?: boolean;
    /** The person's answer in the dialog on the screen. */
    allows?: boolean;
  } = {},
) {
  const {
    session: sessionOver,
    buildCode,
    changed,
    ancestors,
    symlinks,
    origin,
    blocks,
    version,
    credentialsOption,
    allows,
    copyAvailable,
    ...over
  } = options;
  const user = temp();
  const appHome = join(user, "app-home");
  mkdirSync(appHome, { recursive: true });
  const wt = worktree();
  const sessionFor = (id: string) =>
    ({
      id,
      projectId: "p1",
      createdAt: "2026-12-01T09:00:00.000Z",
      role: "agent",
      automationRunId: null,
      issue: null,
      worktreePath: wt,
      rootThreadId: "t1",
      ...sessionOver,
    }) as Session;
  const session = sessionFor("s1");
  const git = fakeGit(() => wt, { changed, ancestors, symlinks, origin, blocks, version });
  const proc = scripted({ buildCode });
  const append = vi.fn();
  let stored = { credentialsOption: credentialsOption ?? true };
  const confirm = vi.fn(async (_request: ConfirmRequest) => allows ?? true);
  const confirmed = new Map<string, string>();
  const service = new ProdPreviewService({
    appHome,
    settings: {
      get: () => stored,
      set: (next) => {
        stored = next;
        return next;
      },
    },
    confirm,
    exec: git.exec,
    session: (id) => (["s1", "s2", "s3"].includes(id) ? sessionFor(id) : undefined),
    project: () =>
      ({
        id: "p1",
        kind: "github",
        github: GITHUB,
        // A field agents can set: the base is the recorded repository's default branch instead.
        defaultBranch: "codeden/feature",
        factoryLimits: { protectedPaths: [] },
      }) as never,
    sandboxed: () => false,
    issueTrust: async () => ({ trusted: true, author: "me" }),
    record: {
      store: { append },
      repo: { find: () => ({ session }) as never, rootTurnIds: () => ["turn1"] },
    },
    keychain: () => true,
    portFree: async () => true,
    platform: "darwin",
    env: ENV,
    pid: 4242,
    spawn: proc.spawn,
    fetch: proc.fetch,
    now: Date.now,
    sleep: async () => {},
    alive: () => false,
    readyTimeoutMs: 5_000,
    stopGraceMs: 10,
    githubToken: async () => "app-token",
    // The project as first recorded with GitHub: the same repository by default.
    firstRecord: () => ({ id: "p1", kind: "github", github: GITHUB }) as never,
    repositories: {
      confirmed: (id) => confirmed.get(id) ?? null,
      confirm: (id, repository) => {
        confirmed.set(id, repository);
      },
    },
    // The copy is off in this version; these tests check the copy itself, through the seam.
    copyAvailable: copyAvailable ?? true,
    ...over,
  });
  const start = {
    confirm: true as const,
    homeMode: "empty" as const,
    credentials: false,
    acknowledgeProtected: false,
    head: HEAD,
    baseCommit: BASE as string | null,
  };
  return { service, session, proc, append, appHome, start, git, wt, confirm };
}

/** The installed home: a real database, and a commit with the same migrations, word for word. */
function installed(appHome: string, wt: string) {
  openDatabase(join(appHome, "codeden.db")).close();
  writeFileSync(join(appHome, "settings.json"), "{}");
  const drizzle = join(import.meta.dirname, "../drizzle");
  for (const { name } of branchMigrations(join(import.meta.dirname, "../../..")) ?? []) {
    mkdirSync(join(wt, "apps", "server", "drizzle", name), { recursive: true });
    copyFileSync(
      join(drizzle, name, "migration.sql"),
      join(wt, "apps", "server", "drizzle", name, "migration.sql"),
    );
  }
  rmSync(join(wt, "apps", "server", "drizzle", "0001_first"), { recursive: true });
}

const serverOf = (spawned: SpawnSpec[]) => spawned.find((s) => s.command.includes("--port"));

describe("a prod preview's life", () => {
  it("makes an empty home, builds the approved commit, starts, answers, stops and deletes it", async () => {
    const { service, proc, appHome, start, git, wt } = setup();
    const plan = await service.plan("s1", false);
    expect(plan.refusal).toBeNull();
    expect(plan).toMatchObject({
      branch: "codeden/feature",
      head: HEAD,
      defaultBranch: "harden",
      baseRepository: "acme/app",
      originMismatch: false,
      baseCommit: BASE,
      baseFrom: "remote",
      changedFiles: 0,
      port: 43300,
    });
    expect((await service.start("s1", start, false)).status).toBe("building");
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    const state = service.state("s1", false);
    expect(state.steps.map((s) => [s.name, s.status])).toEqual([
      ["home", "done"],
      ["install", "done"],
      ["build", "done"],
      ["start", "done"],
    ]);
    expect(state).toMatchObject({
      url: "http://127.0.0.1:43300",
      version: "2026.1201.1000 (from source)",
      homeMode: "empty",
      head: HEAD,
    });
    // No token in the state; the link (this computer only) has it.
    expect(JSON.stringify(state)).not.toContain("preview-token");
    expect(service.link("s1", false)).toBe("http://127.0.0.1:43300/?token=preview-token");
    expect(() => service.link("s1", true)).toThrow(/computer running the app/);
    // Built from the approved commit in a folder of its own, never in the worktree.
    const build = buildDir(prodPreviewHome(appHome, "s1"));
    expect(proc.spawned.every((s) => s.cwd === build)).toBe(true);
    expect(proc.spawned.some((s) => s.cwd === wt)).toBe(false);
    expect(git.calls.some((a) => a.includes("checkout") && a.includes(HEAD))).toBe(true);
    // The home is inside the app's home, under the guard.
    expect(dataDir(prodPreviewHome(appHome, "s1")).startsWith(`${appHome}/`)).toBe(true);
    await service.stop("s1", true, false);
    expect(proc.requests.find((r) => r.url.endsWith("/api/shutdown"))?.auth).toBe(
      "Bearer preview-token",
    );
    expect(existsSync(prodPreviewHome(appHome, "s1"))).toBe(false);
    expect(service.state("s1", false).status).toBe("off");
  });

  it("gives the preview's server its own variables, which agents never inherit", async () => {
    const { service, proc, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    const env = serverOf(proc.spawned)?.env ?? {};
    expect(env.CODEDEN_HARDEN_PREVIEW_SECRETS).toBe("none");
    expect(env.CODEDEN_HARDEN_PREVIEW_PARENT).toBe("4242");
    expect(env.CODEDEN_HARDEN_PREVIEW_ID).toMatch(/^[a-f0-9]{12}$/);
    // Its home, where it keeps which projects may work from GitHub by themselves (none at first).
    expect(env.CODEDEN_HARDEN_PREVIEW_HOME).toMatch(/harden-prod-previews\/s1\/home$/);
    expect(env.CODEDEN_HOME).toBeUndefined();
    expect(Object.keys(env).some((k) => k.startsWith("CODEHARDEN_"))).toBe(false);
    await service.stop("s1", true, false);
  });

  it("passes only allowed variables, so no credential reaches install or build", async () => {
    const { service, proc, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    for (const spec of proc.spawned) {
      for (const name of ["GH_TOKEN", "AWS_SECRET_ACCESS_KEY", "NPM_TOKEN", "SSH_AUTH_SOCK"]) {
        expect(spec.env[name], `${spec.command}: ${name}`).toBeUndefined();
      }
      expect(spec.env.PATH).toBe("/usr/bin");
      expect(spec.env.GH_CONFIG_DIR).toContain("gh-empty");
    }
    await service.stop("s1", true, false);
  });

  it("shows the failing step when the build fails, and runs nothing after it", async () => {
    const { service, proc, start } = setup({ buildCode: 2 });
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("failed"));
    const state = service.state("s1", false);
    expect(state.message).toBe("Build failed with exit code 2.");
    expect(state.steps.find((s) => s.name === "build")).toMatchObject({
      status: "failed",
      exitCode: 2,
    });
    expect(state.steps.find((s) => s.name === "start")?.status).toBe("skipped");
    expect(state.logTail).toContain("pnpm build output");
    expect(serverOf(proc.spawned)).toBeUndefined();
  });

  it("keeps a home when asked, and offers it again", async () => {
    const { service, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", false, false);
    expect(service.state("s1", false).keptHome?.mode).toBe("empty");
    expect((await service.plan("s1", false)).kept.available).toBe(true);
    expect(existsSync(prodPreviewHome(appHome, "s1"))).toBe(true);
  });

  it("turns automatic work from GitHub off again when a kept home is reused, and says so", async () => {
    const { service, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", false, false);
    const list = join(dataDir(prodPreviewHome(appHome, "s1")), PREVIEW_PROJECTS_FILE);
    writeFileSync(list, JSON.stringify({ released: ["p1"] }));
    const plan = await service.plan("s1", false);
    expect(plan.kept.notes.join(" ")).toMatch(/starts off again for every project/);
    await service.start("s1", { ...start, homeMode: "kept" }, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    expect(existsSync(list)).toBe(false);
    await service.stop("s1", true, false);
  });

  it("starts each step with no shell, and keeps zsh's startup files from install and build", async () => {
    const { service, proc, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    const home = dataDir(prodPreviewHome(appHome, "s1"));
    expect(proc.spawned.map((s) => s.argv)).toEqual([
      { file: "pnpm", args: ["install", "--frozen-lockfile"] },
      { file: "pnpm", args: ["build"] },
      {
        file: "node",
        args: ["apps/cli/dist/cli.js", "--home", home, "--port", "43300", "--no-open"],
      },
    ]);
    const [install, build, server] = proc.spawned;
    for (const step of [install, build]) {
      expect(step?.env.ZDOTDIR).toBe(join(prodPreviewHome(appHome, "s1"), "shell-empty"));
      expect(existsSync(step?.env.ZDOTDIR ?? "")).toBe(true);
    }
    // The built app's own agents keep your shell as the installed app's do.
    expect(server?.env.ZDOTDIR).toBeUndefined();
    await service.stop("s1", true, false);
  });
});

describe("what is built is what was approved", () => {
  it("refuses a start when the head moved after the dialog", async () => {
    const { service, start } = setup();
    await expect(service.start("s1", { ...start, head: "d".repeat(40) }, false)).rejects.toThrow(
      /moved/,
    );
  });

  it("refuses a commit without this version's marker, whatever the worktree holds now", async () => {
    const { service, start, wt } = setup();
    writeFileSync(join(wt, HARDEN_PROD_PREVIEW_MARKER_FILE), "export const OLD = 1;\n");
    expect((await service.plan("s1", false)).refusal).toMatch(/made before this version/);
    await expect(service.start("s1", start, false)).rejects.toThrow(/made before this version/);
  });

  it("refuses a commit with a symbolic link, which could point outside the build folder", async () => {
    const { service, start, proc } = setup({ symlinks: ["apps/cli/dist"] });
    expect((await service.plan("s1", false)).refusal).toMatch(/symbolic links \(apps\/cli\/dist\)/);
    await expect(service.start("s1", start, false)).rejects.toThrow(/symbolic links/);
    expect(proc.spawned).toHaveLength(0);
  });

  it("clones without borrowing the repository's objects, and checks out with links as files", async () => {
    const { service, start, git } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    const clone = git.calls.find((a) => a.includes("clone")) ?? [];
    expect(clone).not.toContain("--shared");
    const checkout = git.calls.find((a) => a.includes("checkout")) ?? [];
    expect(checkout).toContain("core.symlinks=false");
    await service.stop("s1", true, false);
  });

  it("refuses a base commit that isn't the base branch's, or one before it", async () => {
    const { service, start, proc } = setup();
    // The head itself as the base: nothing would count as changed.
    await expect(service.start("s1", { ...start, baseCommit: HEAD }, false)).rejects.toThrow(
      /base commit in this start/,
    );
    await expect(
      service.start("s1", { ...start, baseCommit: "a".repeat(40) }, false),
    ).rejects.toThrow(/base commit in this start/);
    expect(proc.spawned).toHaveLength(0);
  });

  it("counts from both the dialog's base and the current one when the base moved on", async () => {
    const OLDER = "f".repeat(40);
    const { service, start, git } = setup({ ancestors: [OLDER] });
    await service.start("s1", { ...start, baseCommit: OLDER }, false);
    // Each comparison starts where the head branched from that base.
    const from = git.calls
      .filter((a) => a.includes("merge-base") && !a.includes("--is-ancestor"))
      .map((a) => a.slice(-2).join(" "));
    expect(from).toContain(`${OLDER} ${HEAD}`);
    expect(from).toContain(`${BASE} ${HEAD}`);
    expect(git.calls.some((a) => a.includes("diff-tree"))).toBe(true);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", true, false);
  });

  it("reads the base from the recorded repository, never from the worktree's origin", async () => {
    const { service, git } = setup();
    const plan = await service.plan("s1", false);
    const listed = git.calls.find((a) => a.includes("ls-remote") && a.includes(REPO_URL)) ?? [];
    expect(listed.slice(-4)).toEqual(["--symref", "--", REPO_URL, "HEAD"]);
    // The base branch is what GitHub says the default branch is, not a field agents can set.
    expect(plan.defaultBranch).toBe("harden");
  });

  it("runs every git call isolated, and only in repositories the server made", async () => {
    const { service, git, wt, start } = setup();
    await service.plan("s1", false);
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    expect(git.calls.length).toBeGreaterThan(5);
    for (const [i, args] of git.calls.entries()) {
      const env = git.envs[i] ?? {};
      // Where git is, to give the checks a fixed PATH: no repository is read.
      if (args[0] === "--version") continue;
      expect(env.PATH).toBe(["/usr/bin", "/usr/bin", "/bin"].join(":"));
      expect(args[0], args.join(" ")).toBe("--no-replace-objects");
      for (const setting of ["core.hooksPath=/dev/null", "protocol.ext.allow=never"]) {
        expect(args, args.join(" ")).toContain(setting);
      }
      expect(env).toMatchObject({
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        // A missing object is an error, never a fetch git starts by itself.
        GIT_NO_LAZY_FETCH: "1",
      });
      expect(env.GIT_CONFIG_GLOBAL).toMatch(/empty\.gitconfig$/);
      // Nothing of the app's own environment but PATH reaches git.
      expect(env.GH_TOKEN).toBeUndefined();
      expect(env.HOME).not.toBe(ENV.HOME);
      // In the worktree, only `origin` is read, never followed and without its includes.
      const where = args[args.indexOf("-C") + 1];
      if (where === wt) {
        expect(args.slice(-4)).toEqual(["config", "--no-includes", "--get", "remote.origin.url"]);
      }
    }
    // The app's own GitHub sign-in reaches only the calls that talk to the recorded repository.
    for (const [i, args] of git.calls.entries()) {
      const signed = git.envs[i]?.HARDEN_PREVIEW_GIT_TOKEN === "app-token";
      // `remote add` only names the address; `ls-remote` and the fetch from it talk to GitHub.
      const toGithub =
        (args.includes("ls-remote") && args.includes(REPO_URL)) ||
        (args.includes("fetch") && args.includes("base"));
      expect(signed, args.join(" ")).toBe(toGithub);
    }
    await service.stop("s1", true, false);
  });

  it("reads no base from a repository other than the first one recorded, until a person confirms it", async () => {
    const earlier = { id: "p1", kind: "github", github: { ...GITHUB, repo: "earlier" } } as never;
    const { service, session, appHome, confirm, git } = setup({ firstRecord: () => earlier });
    installed(appHome, session.worktreePath ?? "");
    const plan = await service.plan("s1", false);
    expect(plan).toMatchObject({
      repositoryChanged: true,
      baseRepository: "acme/app",
      firstRepository: "acme/earlier",
      projectId: "p1",
      changedFiles: null,
      protectedChanged: null,
    });
    expect(plan.credentials.reason).toMatch(/isn't the one it was first recorded with/);
    expect(git.calls.some((a) => a.includes("ls-remote") && a.includes(REPO_URL))).toBe(false);
    // A person confirms the new one on this computer, in the dialog on the screen.
    await expect(service.confirmRepository("p1", true)).rejects.toThrow(/computer running/);
    await service.confirmRepository("p1", false);
    expect(confirm.mock.calls.at(-1)?.[0].message).toMatch(/first recorded with acme\/earlier/);
    const after = await service.plan("s1", false);
    expect(after).toMatchObject({ repositoryChanged: false, baseRepository: "acme/app" });
    expect(after.changedFiles).toBe(0);
  });

  it("keeps the base unread when the confirmation isn't allowed on the screen", async () => {
    const earlier = { id: "p1", kind: "github", github: { ...GITHUB, repo: "earlier" } } as never;
    const { service } = setup({ firstRecord: () => earlier, allows: false });
    await expect(service.confirmRepository("p1", false)).rejects.toThrow(/wasn't allowed/);
    expect((await service.plan("s1", false)).repositoryChanged).toBe(true);
  });
});

describe("while a copy of your setup isn't available (this version)", () => {
  it("offers only an empty home, and refuses a copy or credentials before reading anything", async () => {
    const { service, session, appHome, start, git, confirm, proc } = setup({
      copyAvailable: false,
    });
    installed(appHome, session.worktreePath ?? "");
    const plan = await service.plan("s1", false);
    expect(plan.copy).toMatchObject({ available: false });
    expect(plan.copy.reason).toMatch(/isn't available in this version/);
    expect(plan.credentials.reason).toMatch(/isn't available in this version/);
    expect(plan.empty.available).toBe(true);
    const before = git.calls.length;
    for (const req of [
      { ...start, homeMode: "copy" as const },
      { ...start, homeMode: "copy" as const, credentials: true },
      { ...start, credentials: true },
    ]) {
      await expect(service.start("s1", req, false)).rejects.toMatchObject({
        code: "prod_preview_copy_unavailable",
      });
    }
    // Refused before any git work, copying, dialog or process.
    expect(git.calls.length).toBe(before);
    expect(confirm).not.toHaveBeenCalled();
    expect(proc.spawned).toHaveLength(0);
    await expect(service.setSettings({ credentialsOption: true }, false)).rejects.toMatchObject({
      code: "prod_preview_copy_unavailable",
    });
    expect(confirm).not.toHaveBeenCalled();
    // An empty home starts as before.
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", true, false);
  });

  it("never reuses a home kept from an earlier copy", async () => {
    const { service, appHome, start, git } = setup({ copyAvailable: false });
    mkdirSync(dataDir(prodPreviewHome(appHome, "s1")), { recursive: true });
    noteHome(prodPreviewHome(appHome, "s1"), {
      mode: "copy",
      credentials: false,
      at: "2026-12-01T10:00:00.000Z",
    });
    const plan = await service.plan("s1", false);
    expect(plan.kept.available).toBe(false);
    expect(plan.kept.reason).toMatch(/isn't available in this version/);
    const before = git.calls.length;
    await expect(service.start("s1", { ...start, homeMode: "kept" }, false)).rejects.toMatchObject({
      code: "prod_preview_copy_unavailable",
    });
    expect(git.calls.length).toBe(before);
  });
});

describe("a worktree whose origin was pointed elsewhere", () => {
  it("can't say what changed, and refuses credentials", async () => {
    const { service, session, appHome, start, confirm, append, git } = setup({
      origin: "https://github.com/someone/else.git",
    });
    installed(appHome, session.worktreePath ?? "");
    const plan = await service.plan("s1", false);
    expect(plan).toMatchObject({
      originMismatch: true,
      baseRepository: "acme/app",
      changedFiles: null,
      protectedChanged: null,
    });
    expect(plan.credentials.available).toBe(false);
    expect(plan.credentials.reason).toMatch(/origin isn't the project's repository/);
    expect(git.calls.some((a) => a.includes("ls-remote") && a.includes(REPO_URL))).toBe(false);
    const copy = { ...start, homeMode: "copy" as const, credentials: true };
    for (const acknowledgeProtected of [false, true]) {
      await expect(service.start("s1", { ...copy, acknowledgeProtected }, false)).rejects.toThrow(
        /origin isn't the project's repository/,
      );
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it("can't say what changed for a project with no recorded repository either", async () => {
    const { service } = setup({
      project: () => ({ id: "p1", kind: "local", factoryLimits: { protectedPaths: [] } }) as never,
    });
    const plan = await service.plan("s1", false);
    expect(plan).toMatchObject({
      baseRepository: null,
      changedFiles: null,
      protectedChanged: null,
    });
  });
});

describe("a copy with your credentials", () => {
  it("is recorded, reaches only the built server, is never remembered, and its home always goes", async () => {
    const { service, session, proc, append, appHome, start, confirm } = setup();
    installed(appHome, session.worktreePath ?? "");
    const plan = await service.plan("s1", false);
    expect(plan.migrations).toBe("same");
    expect(plan.credentials.available).toBe(true);
    await service.start("s1", { ...start, homeMode: "copy", credentials: true }, false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0]?.[0]?.[0]?.payload.item.data).toMatchObject({
      event: "credentials_start",
      head: HEAD,
      branch: "codeden/feature",
    });
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    const server = serverOf(proc.spawned);
    expect(server?.env.CODEDEN_HARDEN_PREVIEW_SECRETS).toMatch(/^read:[a-f0-9]{12}$/);
    expect(server?.env.GH_TOKEN).toBe("user-token");
    expect(server?.env.GH_CONFIG_DIR).toBeUndefined();
    // Install and build never had them.
    for (const spec of proc.spawned.filter((s) => s !== server)) {
      expect(spec.env.GH_TOKEN).toBeUndefined();
      expect(spec.env.GH_CONFIG_DIR).toContain("gh-empty");
      expect(spec.env.CODEDEN_HARDEN_PREVIEW_SECRETS).toBeUndefined();
    }
    // Asked to keep it: a home that had your credentials goes anyway.
    await service.stop("s1", false, false);
    expect(existsSync(prodPreviewHome(appHome, "s1"))).toBe(false);
    expect(service.state("s1", false)).toMatchObject({ credentials: false, keptHome: null });
  });

  it("starts only after Allow in the dialog on this computer's screen", async () => {
    const { service, session, appHome, start, append, confirm, proc } = setup({ allows: false });
    installed(appHome, session.worktreePath ?? "");
    const copy = { ...start, homeMode: "copy" as const, credentials: true };
    await expect(service.start("s1", copy, false)).rejects.toThrow(/wasn't allowed in the dialog/);
    expect(confirm).toHaveBeenCalledTimes(1);
    const asked = confirm.mock.calls[0]?.[0];
    expect(asked?.message).toContain("codeden/feature");
    expect(asked?.message).toContain(HEAD.slice(0, 12));
    expect(asked?.allow).toBe("Allow");
    expect(append).not.toHaveBeenCalled();
    expect(proc.spawned).toHaveLength(0);
    // A start without credentials isn't asked about.
    await service.start("s1", { ...start, homeMode: "copy" }, false);
    expect(confirm).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", true, false);
  });

  it("can't be used where the app can't ask on the screen", async () => {
    const { service, session, appHome, start } = setup({ confirm: null });
    installed(appHome, session.worktreePath ?? "");
    expect((await service.plan("s1", false)).credentials.reason).toMatch(/only on macOS/);
    await expect(
      service.start("s1", { ...start, homeMode: "copy", credentials: true }, false),
    ).rejects.toThrow(/only on macOS/);
    const off = setup({ confirm: null, credentialsOption: false });
    await expect(off.service.setSettings({ credentialsOption: true }, false)).rejects.toThrow(
      /only on macOS/,
    );
  });

  it("is switched on only after Allow on the screen, and off at once", async () => {
    const refused = setup({ credentialsOption: false, allows: false });
    await expect(refused.service.setSettings({ credentialsOption: true }, false)).rejects.toThrow(
      /wasn't allowed in the dialog/,
    );
    expect((await refused.service.plan("s1", false)).credentials.reason).toMatch(
      /Settings › Dev previews/,
    );
    await expect(refused.service.setSettings({ credentialsOption: true }, true)).rejects.toThrow(
      /computer running the app/,
    );

    const { service, confirm } = setup({ credentialsOption: false });
    expect(await service.setSettings({ credentialsOption: true }, false)).toEqual({
      credentialsOption: true,
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await service.setSettings({ credentialsOption: false }, false)).toEqual({
      credentialsOption: false,
    });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("is off until the setting is switched on", async () => {
    const { service, session, appHome, start } = setup({ credentialsOption: false });
    installed(appHome, session.worktreePath ?? "");
    expect((await service.plan("s1", false)).credentials.reason).toMatch(/Settings › Dev previews/);
    await expect(
      service.start("s1", { ...start, homeMode: "copy", credentials: true }, false),
    ).rejects.toThrow(/Settings › Dev previews/);
  });

  it("stops with the app, and a home that had your credentials goes with it", async () => {
    const { service, session, proc, appHome, start } = setup();
    installed(appHome, session.worktreePath ?? "");
    await service.start("s1", { ...start, homeMode: "copy", credentials: true }, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.quitAll();
    expect(proc.requests.some((r) => r.url.endsWith("/api/shutdown"))).toBe(true);
    expect(existsSync(prodPreviewHome(appHome, "s1"))).toBe(false);
    expect(service.state("s1", false).status).toBe("off");
  });

  it("needs the dialog's base to be the base branch's commit now", async () => {
    const OLDER = "f".repeat(40);
    const { service, session, appHome, start, confirm, append } = setup({ ancestors: [OLDER] });
    installed(appHome, session.worktreePath ?? "");
    const copy = { ...start, homeMode: "copy" as const, credentials: true, baseCommit: OLDER };
    await expect(service.start("s1", copy, false)).rejects.toThrow(/base branch has moved on/);
    expect(confirm).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it("needs the acknowledgement when the commit changes protected or dependency files", async () => {
    for (const file of [".github/workflows/ci.yml", "apps/web/package.json", "pnpm-lock.yaml"]) {
      const { service, session, appHome, start, append } = setup({ changed: [file] });
      installed(appHome, session.worktreePath ?? "");
      const copy = { ...start, homeMode: "copy" as const, credentials: true };
      expect((await service.plan("s1", false)).protectedChanged).toEqual([file]);
      await expect(service.start("s1", copy, false)).rejects.toThrow(/protected files/);
      expect(append).not.toHaveBeenCalled();
      await service.start("s1", { ...copy, acknowledgeProtected: true }, false);
      expect(append.mock.calls[0]?.[0]?.[0]?.payload.item.data.protectedAcknowledged).toBe(true);
      await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
      await service.stop("s1", true, false);
    }
  });

  it("counts changes from the base commit the dialog showed", async () => {
    const { service, start, git } = setup();
    await service.start("s1", start, false);
    const from = git.calls.filter((a) => a.includes("merge-base")).at(-1) ?? [];
    expect(from.slice(-3)).toEqual(["--end-of-options", BASE, HEAD]);
    const diff = git.calls.filter((a) => a.includes("diff-tree")).at(-1) ?? [];
    expect(diff).toContain("--end-of-options");
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", true, false);
  });

  it("is refused for a session the factory started", async () => {
    const { service, session, appHome, start } = setup({ session: { startedBy: { kind: "pm" } } });
    installed(appHome, session.worktreePath ?? "");
    expect((await service.plan("s1", false)).credentials.reason).toMatch(/not by you/);
    await expect(
      service.start("s1", { ...start, homeMode: "copy", credentials: true }, false),
    ).rejects.toThrow(/not by you/);
  });
});

describe("starts and stops one at a time", () => {
  it("gives a session one preview, however fast the clicks", async () => {
    const { service, proc, start } = setup();
    const results = await Promise.allSettled([
      service.start("s1", start, false),
      service.start("s1", start, false),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    expect(proc.spawned.filter((s) => s.command.includes("--port")).length).toBe(1);
    await service.stop("s1", true, false);
  });

  it("holds to the limit when three sessions start at once", async () => {
    const { service, start } = setup();
    const results = await Promise.allSettled(
      ["s1", "s2", "s3"].map((id) => service.start(id, start, false)),
    );
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(2);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/most at once/);
    for (const id of ["s1", "s2", "s3"]) await service.stop(id, true, false);
  });

  it("refuses a kept home whose database can't be read", async () => {
    const { service, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", false, false);
    writeFileSync(join(dataDir(prodPreviewHome(appHome, "s1")), "codeden.db"), "not a database");
    const plan = await service.plan("s1", false);
    expect(plan.kept.available).toBe(false);
  });

  it("never opens a kept home's database that isn't a plain file (a named pipe, a link)", async () => {
    const { service, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", false, false);
    const db = join(dataDir(prodPreviewHome(appHome, "s1")), "codeden.db");
    // Opening a named pipe would wait for a writer forever; the plan doesn't open it at all.
    execFileSync("mkfifo", [db]);
    expect((await service.plan("s1", false)).kept.available).toBe(false);
    rmSync(db);
    symlinkSync(join(appHome, "codeden.db"), db);
    expect((await service.plan("s1", false)).kept.available).toBe(false);
  });

  it("ends the build folder's git when stopped, without holding the next start", async () => {
    // The worktree's `upload-pack` blocks: the fetch of the build folder never ends by itself.
    const { service, start, git, proc } = setup({ blocks: (args) => args.includes("--depth=1") });
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(git.blocked).toHaveLength(1));
    expect((await service.stop("s1", true, false)).status).toBe("off");
    expect(git.cancelled).toHaveLength(1);
    // The queue is free: another session's start and stop go through.
    await service.start("s2", start, false);
    await vi.waitFor(() => expect(git.blocked).toHaveLength(2));
    await service.stop("s2", true, false);
    expect(git.cancelled).toHaveLength(2);
    expect(proc.spawned).toHaveLength(0);
  });

  it("drops a start still being checked when it is stopped, and ends the check's git", async () => {
    const { service, start, git, proc } = setup({
      blocks: (args) => args.some((a) => a.startsWith("--upload-pack=")),
    });
    const starting = service.start("s1", start, false);
    await vi.waitFor(() => expect(git.blocked).toHaveLength(1));
    await service.stop("s1", false, false);
    await expect(starting).rejects.toThrow(/stopped while it was being checked/);
    expect(git.cancelled).toHaveLength(1);
    expect(service.state("s1", false).status).toBe("off");
    expect(proc.spawned).toHaveLength(0);
  });

  it("drops a start stopped while git's version is first read", async () => {
    const { service, start, git, proc } = setup({ blocks: (args) => args[0] === "--version" });
    const starting = service.start("s1", start, false);
    await vi.waitFor(() => expect(git.blocked).toHaveLength(1));
    await service.stop("s1", false, false);
    git.release();
    await expect(starting).rejects.toThrow(/stopped while it was being checked/);
    expect(proc.spawned).toHaveLength(0);
    expect(service.state("s1", false).status).toBe("off");
  });
});

describe("what a start refuses", () => {
  it("another device, and a copy that can't be made", async () => {
    const { service, start } = setup();
    await expect(service.start("s1", start, true)).rejects.toThrow(/computer running the app/);
    // The app home has no database here: no copy.
    await expect(service.start("s1", { ...start, homeMode: "copy" }, false)).rejects.toThrow(
      /no database/,
    );
  });

  it("credentials without a copy, or when this app keeps none in the keychain", async () => {
    const { service, start } = setup({ keychain: () => false });
    await expect(service.start("s1", { ...start, credentials: true }, false)).rejects.toThrow(
      /only with a copy/,
    );
    const plan = await service.plan("s1", false);
    expect(plan.credentials.available).toBe(false);
  });

  it("a session that works in a sandbox, and a server that is itself a preview", async () => {
    expect(setup({ sandboxed: () => true }).service.state("s1", false).unavailable).toMatch(
      /sandbox/,
    );
    expect(
      setup({ env: { CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab" } }).service.state("s1", false)
        .unavailable,
    ).toMatch(/itself a prod preview/);
  });

  it("decides who may have one before any git runs", async () => {
    for (const over of [
      { sandboxed: () => true },
      { platform: "win32" as const },
      { env: { CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab" } },
    ]) {
      const { service, git, start } = setup(over);
      const plan = await service.plan("s1", false);
      expect(plan.refusal).not.toBeNull();
      expect(plan.head).toBeNull();
      await expect(service.start("s1", start, false)).rejects.toThrow();
      expect(git.calls).toEqual([]);
    }
    const { service, git } = setup();
    expect((await service.plan("s1", true)).refusal).toMatch(/computer running the app/);
    expect(git.calls).toEqual([]);
  });
});

describe("git older than the checks need", () => {
  it("is refused in the dialog and at a start, and nothing else of git runs", async () => {
    const { service, git, start, proc } = setup({ version: "git version 2.39.5 (Apple Git-154)" });
    const plan = await service.plan("s1", false);
    expect(plan.refusal).toMatch(/needs git 2\.45\.1 or newer, and this computer has git 2\.39\.5/);
    expect(plan.empty.available).toBe(false);
    await expect(service.start("s1", start, false)).rejects.toThrow(/needs git 2\.45\.1 or newer/);
    // Read once, then remembered.
    expect(git.calls).toEqual([["--version"]]);
    expect(proc.spawned).toHaveLength(0);
  });
});

describe("the polling of a session's state", () => {
  it("answers at once when the worktree's package.json is a named pipe", () => {
    const { service, wt } = setup();
    rmSync(join(wt, "package.json"));
    execFileSync("mkfifo", [join(wt, "package.json")]);
    // A plain read of it would wait for a writer forever, on the server's own thread.
    const state = service.state("s1", false);
    expect(state.unavailable).toMatch(/isn't a checkout of this app's own repository/);
  });
});

describe("the dialog's checks", () => {
  const blocksHead = (args: string[]) => args.some((a) => a.startsWith("--upload-pack="));

  it("run at most two at once, and the others wait their turn", async () => {
    const { service, git, appHome } = setup({ blocks: blocksHead });
    const dropped = [new AbortController(), new AbortController(), new AbortController()];
    const plans = dropped.map((c) => service.plan("s1", false, c.signal).catch((e) => e));
    await vi.waitFor(() => expect(git.blocked).toHaveLength(2));
    // The third waits for a slot: its git hasn't started.
    expect(git.calls.filter(blocksHead)).toHaveLength(2);
    dropped[0]?.abort();
    await vi.waitFor(() => expect(git.blocked).toHaveLength(3));
    dropped[1]?.abort();
    dropped[2]?.abort();
    const answers = await Promise.all(plans);
    for (const answer of answers) expect(String(answer)).toMatch(/cancelled/);
    // Every check's scratch repository is gone.
    expect(readdirSync(join(appHome, "harden-prod-preview-checks"))).toEqual([]);
  });

  it("leave nothing waiting on the app's own signal once they are done", async () => {
    const { service, git } = setup({ blocks: blocksHead });
    const plans = [1, 2, 3].map(() => service.plan("s1", false));
    await vi.waitFor(() => expect(git.blocked).toHaveLength(2));
    git.release();
    await vi.waitFor(() => expect(git.blocked).toHaveLength(3));
    git.release();
    for (const plan of await Promise.all(plans)) expect(plan.refusal).toBeNull();
    // The third waited for a slot; its wait is taken back from the signal it listened on.
    const closing = (service as unknown as { closing: AbortController }).closing.signal;
    expect(getEventListeners(closing, "abort")).toHaveLength(0);
  });

  it("end when the app quits", async () => {
    const { service, git, appHome } = setup({ blocks: blocksHead });
    const plan = service.plan("s1", false).catch((e) => e);
    await vi.waitFor(() => expect(git.blocked).toHaveLength(1));
    await service.quitAll();
    expect(String(await plan)).toMatch(/cancelled/);
    expect(git.cancelled).toHaveLength(1);
    expect(readdirSync(join(appHome, "harden-prod-preview-checks"))).toEqual([]);
  });

  it("refuse a head that isn't a commit, in the dialog", async () => {
    const { service, git } = setup();
    const exec = git.exec;
    const tagged = setup({
      exec: async (command, args, options) =>
        args.includes("cat-file") && args.includes("-t")
          ? { ...(await exec(command, args, options)), stdout: "tag\n" }
          : exec(command, args, options),
    });
    expect((await tagged.service.plan("s1", false)).refusal).toMatch(/other than a commit/);
    expect((await service.plan("s1", false)).refusal).toBeNull();
  });

  it("read the commit's files and its migrations in one batch each, the ids on standard input", async () => {
    const { service, git, wt } = setup();
    mkdirSync(join(wt, "apps", "server", "drizzle", "0002_second"), { recursive: true });
    writeFileSync(join(wt, "apps", "server", "drizzle", "0002_second", "migration.sql"), "");
    await service.plan("s1", false);
    expect(git.calls.filter((a) => a.includes("--batch"))).toHaveLength(2);
    expect(git.batches.map((b) => b.split("\n").filter(Boolean).length).sort()).toEqual([2, 3]);
    // The files' ids are fetched from the list on standard input, never named on a command line.
    const fetches = git.calls.filter((a) => a.includes("fetch") && a.includes("--stdin"));
    expect(fetches).toHaveLength(2);
    for (const args of fetches) expect(args.at(-1)).toBe("src");
  });
});

describe("a kept home", () => {
  it("isn't offered, or started, when its home folder has become a link", async () => {
    const { service, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", false, false);
    const home = dataDir(prodPreviewHome(appHome, "s1"));
    rmSync(home, { recursive: true });
    symlinkSync(temp(), home);
    expect((await service.plan("s1", false)).kept.available).toBe(false);
    await expect(service.start("s1", { ...start, homeMode: "kept" }, false)).rejects.toThrow();
  });
});
