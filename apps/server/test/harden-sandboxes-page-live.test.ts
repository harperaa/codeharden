import type { Project, RunnerRecord, Session, WorktreeCleanupOutcome } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import { type SandboxesLiveDeps, SandboxesPageLive } from "../src/harden/sandboxes/page-live";

/**
 * Settings › Sandboxes, its live list, Stop and Delete (`page-live.ts`), over a scripted service:
 * the cases the server-level suite (`harden-sandboxes-live.test.ts`) doesn't reach. No server,
 * no runner.
 */

const KEPT: WorktreeCleanupOutcome = {
  status: "kept_changes",
  message: "Its clone holds work that isn't pushed",
};
const GONE: WorktreeCleanupOutcome = { status: "removed", message: null };

interface Listed {
  name: string;
  sessionId: string | null;
  recordId: string | null;
  projectId?: string | null;
  state?: "running" | "stopped";
}

function backend(id: string, label: string, list: () => Promise<Listed[]>) {
  return {
    id,
    driver: { label, capabilities: () => ({ processLogs: false }) },
    created: undefined,
    stop: vi.fn(async () => {}),
    listOwn: vi.fn(async () =>
      (await list()).map((s) => ({
        state: "running",
        projectId: null,
        createdAt: "2026-12-03T09:00:00.000Z",
        runExpiresAt: null,
        costUsd: null,
        costSource: "estimated",
        runStartedAt: null,
        version: null,
        ...s,
      })),
    ),
  };
}

function setup(opts: {
  listed: Listed[];
  /** A second backend whose list throws. */
  brokenBackend?: boolean;
  sessions?: Session[];
  records?: RunnerRecord[];
  projects?: Project[];
  released?: WorktreeCleanupOutcome | null;
}) {
  const fake = backend("fake-sandbox", "Fake", async () => opts.listed);
  const broken = backend("vercel-sandbox", "Vercel", async () => {
    throw new Error("401: the token was revoked");
  });
  const all = opts.brokenBackend ? [broken, fake] : [fake];
  const release = vi.fn(async () => (opts.released === undefined ? GONE : opts.released));
  const removeUnowned = vi.fn(async () => GONE);
  const archive = vi.fn(async (_id: string, _o: { force: boolean }) => GONE);
  const sandboxes = {
    docker: null,
    cloud: {
      all: async () => all,
      backend: async (id: string) => all.find((b) => b.id === id),
    },
    config: { missing: async () => [] },
    records: () => opts.records ?? [],
    ledger: {
      sandboxTotals: () => ({ rows: 0 }),
      db: { marks: () => [] },
    },
    handoffs: { holds: () => undefined },
    release,
    removeUnowned,
  };
  const sessions = new Map((opts.sessions ?? []).map((s) => [s.id, s]));
  const deps = {
    sandboxes,
    session: (id: string) => sessions.get(id),
    projects: () => opts.projects ?? [],
    archive,
  } as unknown as SandboxesLiveDeps;
  return { live: new SandboxesPageLive(deps), fake, broken, release, removeUnowned, archive };
}

const session = (over: Partial<Session> = {}) =>
  ({
    id: "ses-1",
    projectId: "prj-1",
    runnerId: "rn-1",
    title: "Fix the login",
    status: "idle",
    archivedAt: null,
    ...over,
  }) as unknown as Session;

const record = (over: Partial<RunnerRecord> = {}) =>
  ({
    id: "run-1",
    runnerId: "rn-1",
    backend: "fake-sandbox",
    sandboxRef: "sbx-1",
    sessionId: "ses-1",
    projectId: "prj-1",
    state: "ready",
    ...over,
  }) as unknown as RunnerRecord;

const project = (over: Partial<Project> = {}) =>
  ({ id: "prj-1", name: "Shop", archivedAt: null, ...over }) as unknown as Project;

describe("a backend whose list can't be read", () => {
  it("shows as a problem, not as an empty list, and the other backends still list", async () => {
    const env = setup({
      brokenBackend: true,
      listed: [{ name: "sbx-1", sessionId: null, recordId: null }],
    });
    const page = await env.live.list(false);
    expect(page.problems).toEqual([
      { backendLabel: "Vercel", message: expect.stringContaining("the token was revoked") },
    ]);
    expect(page.sandboxes.map((s) => s.name)).toEqual(["sbx-1"]);
  });

  it("is a problem even when it is the only backend", async () => {
    const env = setup({ brokenBackend: true, listed: [] });
    env.fake.listOwn.mockRejectedValueOnce(new Error("network down"));
    const page = await env.live.list(false);
    expect(page.sandboxes).toEqual([]);
    expect(page.problems.map((p) => p.backendLabel).sort()).toEqual(["Fake", "Vercel"]);
  });

  it("is skipped, not a problem, while its credentials aren't set", async () => {
    const env = setup({ brokenBackend: true, listed: [] });
    const missing = vi.fn(async (driver: { label: string }) =>
      driver.label === "Vercel" ? ["token"] : [],
    );
    (env.live as unknown as { deps: { sandboxes: { config: unknown } } }).deps.sandboxes.config = {
      missing,
    };
    const page = await env.live.list(false);
    expect(page.problems).toEqual([]);
    expect(env.broken.listOwn).not.toHaveBeenCalled();
  });
});

describe("a sandbox without a live session", () => {
  it("is listed as an orphan when it has no session at all, and Delete is never forced", async () => {
    const env = setup({ listed: [{ name: "sbx-9", sessionId: null, recordId: null }] });
    const [row] = (await env.live.list(false)).sandboxes;
    expect(row).toMatchObject({ name: "sbx-9", sessionId: null, orphan: true, busy: false });

    await env.live.remove("fake-sandbox", "sbx-9", false);
    expect(env.removeUnowned).toHaveBeenCalledWith(env.fake, expect.anything(), undefined, {
      force: false,
    });
    expect(env.archive).not.toHaveBeenCalled();
  });

  it("is listed with its archived project's name, and deleted by the archive rule", async () => {
    const env = setup({
      listed: [{ name: "sbx-1", sessionId: "ses-1", recordId: "run-1" }],
      sessions: [session({ archivedAt: "2026-12-02T00:00:00.000Z" } as Partial<Session>)],
      records: [record()],
      projects: [project({ archivedAt: "2026-12-02T00:00:00.000Z" } as Partial<Project>)],
    });
    const [row] = (await env.live.list(false)).sandboxes;
    expect(row).toMatchObject({
      sessionId: "ses-1",
      projectId: "prj-1",
      projectName: "Shop",
      orphan: true,
    });

    await env.live.remove("fake-sandbox", "sbx-1", false);
    expect(env.release).toHaveBeenCalledWith(expect.objectContaining({ id: "ses-1" }), {
      force: false,
    });
    expect(env.removeUnowned).not.toHaveBeenCalled();
  });

  it("is listed under a project that is gone, with no name for it", async () => {
    const env = setup({
      listed: [{ name: "sbx-1", sessionId: "ses-1", recordId: "run-1" }],
      sessions: [session({ projectId: "prj-deleted" })],
      records: [record({ projectId: "prj-deleted" } as Partial<RunnerRecord>)],
    });
    const [row] = (await env.live.list(false)).sandboxes;
    expect(row).toMatchObject({ projectId: "prj-deleted", projectName: null, orphan: false });
  });
});

describe("Delete", () => {
  it("leaves the sandbox of an archived session that the archive rule keeps", async () => {
    const env = setup({
      listed: [{ name: "sbx-1", sessionId: "ses-1", recordId: "run-1" }],
      sessions: [session({ archivedAt: "2026-12-02T00:00:00.000Z" } as Partial<Session>)],
      records: [record()],
      released: KEPT,
    });
    await expect(env.live.remove("fake-sandbox", "sbx-1", false)).resolves.toBe(KEPT);
    expect(env.release).toHaveBeenCalledWith(expect.anything(), { force: false });
    // Nothing else deletes it behind the rule's back.
    expect(env.removeUnowned).not.toHaveBeenCalled();
    expect(env.fake.stop).not.toHaveBeenCalled();
  });

  it("archives a live session through upstream's archive, which stops it and its turn first", async () => {
    const env = setup({
      listed: [{ name: "sbx-1", sessionId: "ses-1", recordId: "run-1" }],
      sessions: [session({ status: "running" } as Partial<Session>)],
      records: [record()],
    });
    const [row] = (await env.live.list(false)).sandboxes;
    expect(row).toMatchObject({ busy: true, orphan: false });

    await env.live.remove("fake-sandbox", "sbx-1", false);
    expect(env.archive).toHaveBeenCalledWith("ses-1", { force: false });
    expect(env.release).not.toHaveBeenCalled();
    expect(env.removeUnowned).not.toHaveBeenCalled();
  });

  it("passes a person's force on, and only theirs", async () => {
    const env = setup({
      listed: [{ name: "sbx-1", sessionId: "ses-1", recordId: "run-1" }],
      sessions: [session()],
      records: [record()],
    });
    await env.live.remove("fake-sandbox", "sbx-1", true);
    expect(env.archive).toHaveBeenCalledWith("ses-1", { force: true });
  });

  it("goes by the unowned rule when the session moved to another runner", async () => {
    const env = setup({
      listed: [{ name: "sbx-1", sessionId: "ses-1", recordId: "run-1" }],
      sessions: [session({ runnerId: "rn-2" } as Partial<Session>)],
      records: [record()],
    });
    await env.live.remove("fake-sandbox", "sbx-1", false);
    expect(env.archive).not.toHaveBeenCalled();
    expect(env.removeUnowned).toHaveBeenCalledWith(
      env.fake,
      expect.anything(),
      expect.objectContaining({ id: "run-1" }),
      { force: false },
    );
  });

  it("refuses a sandbox the backend doesn't list as this install's", async () => {
    const env = setup({ listed: [] });
    await expect(env.live.remove("fake-sandbox", "sbx-other", true)).rejects.toMatchObject({
      status: 404,
      code: "sandbox_not_found",
    });
    expect(env.removeUnowned).not.toHaveBeenCalled();
  });
});
