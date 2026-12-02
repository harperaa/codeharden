import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { dataDir, prodPreviewHome } from "../src/harden/prod-preview/home";
import { type ProdPreviewDeps, ProdPreviewService } from "../src/harden/prod-preview/service";
import type { Exec } from "../src/services/exec";

const HEAD = "c".repeat(40);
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

const git: Exec = async (_command, args) => {
  const out = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: "git",
  });
  if (args.includes("rev-parse")) return out(`${HEAD}\n`);
  if (args.includes("symbolic-ref")) return out("codeden/feature\n");
  return out("");
};

/** Scripted processes: install and build end at once (`buildCode`), start runs until stopped. */
function scripted(opts: { buildCode?: number } = {}) {
  const spawned: SpawnSpec[] = [];
  const stopped: string[] = [];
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
        stopped.push(spec.command);
        end({ code: null, signal: "SIGTERM" });
      },
      killNow() {},
    };
  };
  const requests: Array<{ url: string; auth: string | null }> = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, auth: headers.get("authorization") });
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
  return { spawn, spawned, stopped, fetch, requests };
}

function setup(
  options: Partial<Omit<ProdPreviewDeps, "session">> & {
    session?: Partial<Session>;
    buildCode?: number;
  } = {},
) {
  const { session: sessionOver, buildCode, ...over } = options;
  const user = temp();
  const appHome = join(user, "app-home");
  mkdirSync(appHome, { recursive: true });
  const wt = worktree();
  const session = {
    id: "s1",
    projectId: "p1",
    role: "agent",
    automationRunId: null,
    issue: null,
    worktreePath: wt,
    rootThreadId: "t1",
    ...sessionOver,
  } as Session;
  const proc = scripted({ buildCode });
  const append = vi.fn();
  const service = new ProdPreviewService({
    appHome,
    exec: git,
    session: (id) => (id === session.id ? session : undefined),
    project: () =>
      ({ id: "p1", defaultBranch: "harden", factoryLimits: { protectedPaths: [] } }) as never,
    sandboxed: () => false,
    issueTrust: async () => ({ trusted: true, author: "me" }),
    record: {
      store: { append },
      repo: { find: () => ({ session }) as never, rootTurnIds: () => ["turn1"] },
    },
    keychain: () => true,
    portFree: async () => true,
    platform: "darwin",
    env: { PATH: "/usr/bin", GH_TOKEN: "user-token", CODEDEN_HOME: "/elsewhere" },
    pid: 4242,
    spawn: proc.spawn,
    fetch: proc.fetch,
    now: Date.now,
    sleep: async () => {},
    alive: () => false,
    readyTimeoutMs: 5_000,
    stopGraceMs: 10,
    ...over,
  });
  const start = {
    confirm: true as const,
    homeMode: "empty" as const,
    credentials: false,
    acknowledgeProtected: false,
    head: HEAD,
  };
  return { service, session, proc, append, appHome, start };
}

describe("a prod preview's life", () => {
  it("makes an empty home, installs, builds, starts and answers, then stops and deletes it", async () => {
    const { service, proc, appHome, start } = setup();
    const plan = await service.plan("s1", false);
    expect(plan.refusal).toBeNull();
    expect(plan).toMatchObject({
      branch: "codeden/feature",
      head: HEAD,
      changedFiles: 0,
      port: 43300,
    });
    expect(plan.copy.available).toBe(false);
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
    });
    // No token in the state; the link (this computer only) has it.
    expect(JSON.stringify(state)).not.toContain("preview-token");
    expect(service.link("s1", false)).toBe("http://127.0.0.1:43300/?token=preview-token");
    expect(() => service.link("s1", true)).toThrow(/computer running the app/);

    const [, , server] = proc.spawned;
    expect(server?.command).toMatch(
      /^node apps\/cli\/dist\/cli\.js --home '.+' --port 43300 --no-open$/,
    );
    expect(server?.env.CODEHARDEN_PREVIEW_SECRETS).toBe("none");
    expect(server?.env.CODEHARDEN_PREVIEW_PARENT).toBe("4242");
    expect(server?.env.GH_TOKEN).toBeUndefined();
    expect(server?.env.CODEDEN_HOME).toBeUndefined();
    expect(server?.env.GH_CONFIG_DIR).toContain("gh-empty");

    const home = dataDir(prodPreviewHome(appHome, "s1"));
    expect(home.startsWith(`${appHome}/`)).toBe(false);
    await service.stop("s1", true, false);
    expect(proc.requests.find((r) => r.url.endsWith("/api/shutdown"))?.auth).toBe(
      "Bearer preview-token",
    );
    expect(existsSync(prodPreviewHome(appHome, "s1"))).toBe(false);
    expect(service.state("s1", false).status).toBe("off");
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
    expect(proc.spawned.some((s) => s.command.includes("--port"))).toBe(false);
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
});

describe("a copy with your credentials", () => {
  /** The installed home: a real database, and the branch with the same migrations. */
  function installed(appHome: string, wt: string) {
    openDatabase(join(appHome, "codeden.db")).close();
    writeFileSync(join(appHome, "settings.json"), "{}");
    const repo = join(import.meta.dirname, "../../..");
    for (const name of branchMigrations(repo) ?? []) {
      mkdirSync(join(wt, "apps", "server", "drizzle", name), { recursive: true });
      writeFileSync(join(wt, "apps", "server", "drizzle", name, "migration.sql"), "");
    }
    rmSync(join(wt, "apps", "server", "drizzle", "0001_first"), { recursive: true });
  }

  it("is recorded, read only, never remembered, and its home always goes", async () => {
    const { service, session, proc, append, appHome, start } = setup();
    installed(appHome, session.worktreePath ?? "");
    const plan = await service.plan("s1", false);
    expect(plan.migrations).toBe("same");
    expect(plan.credentials.available).toBe(true);
    await service.start("s1", { ...start, homeMode: "copy", credentials: true }, false);
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0]?.[0]?.[0]?.payload.item.data).toMatchObject({
      event: "credentials_start",
      head: HEAD,
      branch: "codeden/feature",
    });
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    const server = proc.spawned.find((s) => s.command.includes("--port"));
    expect(server?.env.CODEHARDEN_PREVIEW_SECRETS).toMatch(/^read:[a-f0-9]{12}$/);
    expect(server?.env.GH_TOKEN).toBe("user-token");
    expect(server?.env.GH_CONFIG_DIR).toBeUndefined();
    // Asked to keep it: a home that had your credentials goes anyway.
    await service.stop("s1", false, false);
    expect(existsSync(prodPreviewHome(appHome, "s1"))).toBe(false);
    const after = service.state("s1", false);
    expect(after).toMatchObject({ credentials: false, keptHome: null });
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

  it("needs the acknowledgement when the branch changes protected files", async () => {
    const changed: Exec = async (command, args, opts) =>
      args.includes("diff") && args.includes("harden...HEAD")
        ? {
            code: 0,
            stdout: ".github/workflows/ci.yml\0",
            stderr: "",
            notFound: false,
            timedOut: false,
            path: "git",
          }
        : git(command, args, opts);
    const { service, session, appHome, start, append } = setup({ exec: changed });
    installed(appHome, session.worktreePath ?? "");
    const copy = { ...start, homeMode: "copy" as const, credentials: true };
    expect((await service.plan("s1", false)).protectedChanged).toEqual([
      ".github/workflows/ci.yml",
    ]);
    await expect(service.start("s1", copy, false)).rejects.toThrow(/protected files/);
    expect(append).not.toHaveBeenCalled();
    await service.start("s1", { ...copy, acknowledgeProtected: true }, false);
    expect(append.mock.calls[0]?.[0]?.[0]?.payload.item.data.protectedAcknowledged).toBe(true);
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

  it("refuses a kept home whose database can't be read", async () => {
    const { service, appHome, start } = setup();
    await service.start("s1", start, false);
    await vi.waitFor(() => expect(service.state("s1", false).status).toBe("running"));
    await service.stop("s1", false, false);
    writeFileSync(join(dataDir(prodPreviewHome(appHome, "s1")), "codeden.db"), "not a database");
    const plan = await service.plan("s1", false);
    expect(plan.kept.available).toBe(false);
  });
});

describe("what a start refuses", () => {
  it("another device, a moved branch, a copy that can't be made", async () => {
    const { service, start } = setup();
    await expect(service.start("s1", start, true)).rejects.toThrow(/computer running the app/);
    await expect(service.start("s1", { ...start, head: "d".repeat(40) }, false)).rejects.toThrow(
      /moved/,
    );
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

  it("a third preview at once", async () => {
    const one = setup();
    await one.service.start("s1", one.start, false);
    await vi.waitFor(() => expect(one.service.state("s1", false).status).toBe("running"));
    const others = (one.service as unknown as { runs: Map<string, { active: boolean }> }).runs;
    others.set("s-other", { active: true });
    others.set("s-third", { active: true });
    await one.service.stop("s1", true, false);
    expect((await one.service.plan("s1", false)).refusal).toMatch(/most at once/);
  });

  it("a session that works in a sandbox, and a server that is itself a preview", async () => {
    expect(setup({ sandboxed: () => true }).service.state("s1", false).unavailable).toMatch(
      /sandbox/,
    );
    expect(
      setup({ env: { CODEHARDEN_PREVIEW_SECRETS: "none" } }).service.state("s1", false).unavailable,
    ).toMatch(/itself a prod preview/);
  });
});
