import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  changesThisComputerSettings,
  hardenThisComputer,
  THIS_COMPUTER_HARDEN_SETTINGS,
  THIS_COMPUTER_WORKTREE_SETTINGS,
} from "../src/harden/this-computer";
import { errorResponse } from "../src/routes/validate";

/**
 * Settings and actions CodeHarden takes only from the computer running it: a paired device is
 * refused (403), this computer isn't, and a remote save that leaves the guarded values as they
 * are still goes through. The route handler still reads the body the guard read.
 */

const HERE = "127.0.0.1";
const PHONE = "192.168.1.20";

const current = {
  worktrees: {
    cleanup: true,
    afterDays: 7,
    remoteOnly: "off",
    factoryBoxBackups: false,
    retireBranches: false,
    poolSize: 2,
  },
  harden: {
    decisionStyle: "resolve",
    factoryAppPreview: false,
    factoryCheckoutFollows: false,
    antigravity: false,
    antigravityWorkspaceConfig: false,
  },
};

/** Levels in use: `open` ids are Unrestricted already, `follows` follows Settings. */
const LEVELS: Record<string, string | null> = {
  open: "unrestricted",
  plain: "auto",
  follows: null,
};
const levelOf = (id: string) => {
  if (!(id in LEVELS)) throw new Error(`No ${id}`);
  return LEVELS[id];
};

function app(defaultLevel = "auto") {
  return new Hono()
    .onError((e, c) => errorResponse(e, c))
    .use(
      "*",
      hardenThisComputer(
        () => current,
        {
          settings: () => defaultLevel,
          project: levelOf,
          session: levelOf,
          conflict: levelOf,
        },
        () => [
          { id: "p-local", kind: "local", isGitRepo: true },
          { id: "p-github", kind: "github", isGitRepo: true },
        ],
      ),
    )
    .post("/api/prs/:id/:action", (c) => c.json({ id: c.req.param("id") }))
    .post("/api/sessions", async (c) => c.json({ got: await c.req.json() }))
    .patch("/api/sessions/:id", async (c) => c.json({ got: await c.req.json() }))
    .post("/api/projects", async (c) => c.json({ got: await c.req.json() }))
    .patch("/api/projects/:id", async (c) => c.json({ got: await c.req.json() }))
    .post("/api/conflicts/:id/resolve", async (c) => c.json({ got: await c.req.json() }))
    .patch("/api/settings", async (c) => c.json({ got: await c.req.json() }))
    .post("/api/execution/storage", (c) => c.json({ ok: true }))
    .post("/api/setup/cli-updates", (c) => c.json({ ok: true }))
    .post("/api/setup/complete", (c) => c.json({ ok: true }))
    .get("/api/tutorial", (c) => c.json({ ok: true }))
    .post("/api/tutorial/open", (c) => c.json({ ok: true }))
    .post("/api/tutorial/answer", (c) => c.json({ ok: true }));
}

async function call(method: string, path: string, body: unknown, peer: string, level?: string) {
  const res = await app(level).request(
    path,
    {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    { incoming: { socket: { remoteAddress: peer } } },
  );
  return { status: res.status, body: (await res.json()) as unknown };
}

describe("this-computer settings and actions", () => {
  it.each(THIS_COMPUTER_WORKTREE_SETTINGS)(
    "refuses a paired device changing worktrees.%s",
    async (key) => {
      const changed = { remoteOnly: "docker", afterDays: 1 } as Record<string, unknown>;
      const value =
        key in changed ? changed[key] : !(current.worktrees as Record<string, unknown>)[key];
      const res = await call("PATCH", "/api/settings", { worktrees: { [key]: value } }, PHONE);
      expect(res.status).toBe(403);
    },
  );

  it.each(THIS_COMPUTER_HARDEN_SETTINGS)(
    "refuses a paired device changing harden.%s",
    async (key) => {
      const res = await call("PATCH", "/api/settings", { harden: { [key]: true } }, PHONE);
      expect(res.status).toBe(403);
      expect((await call("PATCH", "/api/settings", { harden: { [key]: true } }, HERE)).status).toBe(
        200,
      );
    },
  );

  it("lets a paired device save the same values, and other settings", async () => {
    const patch = {
      worktrees: { cleanup: true, afterDays: 7, poolSize: 3 },
      harden: { factoryAppPreview: false, decisionStyle: "report_all" },
      theme: "dark",
    };
    const res = await call("PATCH", "/api/settings", patch, PHONE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ got: patch });
  });

  it("lets this computer change them, and the handler still reads the body", async () => {
    const patch = { worktrees: { cleanup: false, afterDays: 30, remoteOnly: "docker" } };
    const res = await call("PATCH", "/api/settings", patch, HERE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ got: patch });
  });

  it("refuses the workspace and CLI install actions from a paired device only", async () => {
    for (const path of ["/api/execution/storage", "/api/setup/cli-updates"]) {
      expect((await call("POST", path, { action: "pause" }, PHONE)).status).toBe(403);
      expect((await call("POST", path, { action: "pause" }, HERE)).status).toBe(200);
    }
    expect((await call("POST", "/api/setup/complete", {}, PHONE)).status).toBe(200);
  });

  it("keeps the factory tutorial on this computer, reading it included", async () => {
    const ask = async (method: string, path: string, peer: string) =>
      (await app().request(path, { method }, { incoming: { socket: { remoteAddress: peer } } }))
        .status;
    for (const [method, path] of [
      ["GET", "/api/tutorial"],
      ["HEAD", "/api/tutorial"],
      ["POST", "/api/tutorial/open"],
      ["POST", "/api/tutorial/answer"],
    ] as const) {
      expect(await ask(method, path, PHONE), `${method} ${path}`).toBe(403);
      expect(await ask(method, path, HERE), `${method} ${path}`).toBe(200);
    }
  });

  it("keeps merging, closing and undoing local work on this computer", async () => {
    for (const action of ["merge", "close", "undo"]) {
      for (const id of ["p-local:3", "p-local%3A3", "p%2Dlocal%3a3"]) {
        const path = `/api/prs/${id}/${action}`;
        expect((await call("POST", path, {}, PHONE)).status, path).toBe(403);
        expect(await call("POST", path, {}, HERE), path).toEqual({
          status: 200,
          body: { id: "p-local:3" },
        });
      }
      // A GitHub project's pull request is GitHub's, as before.
      expect((await call("POST", `/api/prs/p-github%3A3/${action}`, {}, PHONE)).status).toBe(200);
    }
  });

  const UNRESTRICTED = { autonomy: "unrestricted" };
  const start = (projectId: string | null, autonomy = "unrestricted") => ({ projectId, autonomy });

  it.each([
    ["PATCH", "/api/settings", { autonomy: { default: "unrestricted" } }],
    ["POST", "/api/sessions", start("plain")],
    ["POST", "/api/sessions", start("follows")],
    ["POST", "/api/sessions", start("unknown")],
    ["POST", "/api/sessions", start(null)],
    ["PATCH", "/api/sessions/plain", UNRESTRICTED],
    ["PATCH", "/api/sessions/unknown", UNRESTRICTED],
    ["PATCH", "/api/sessions/pl%61in", { ...UNRESTRICTED, title: "x" }],
    ["POST", "/api/projects", { source: {}, ...UNRESTRICTED }],
    ["PATCH", "/api/projects/plain", UNRESTRICTED],
    ["PATCH", "/api/projects/follows", UNRESTRICTED],
    ["POST", "/api/conflicts/plain/resolve", { resolution: "wait", start: start("plain") }],
  ] as const)(
    "takes Unrestricted only from this computer: %s %s %j",
    async (method, path, body) => {
      const refused = await call(method, path, body, PHONE);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        error: { message: "Unrestricted can only be chosen on the computer running CodeHarden." },
      });
      expect((await call(method, path, body, HERE)).body).toEqual({ got: body });
    },
  );

  it("lets a paired device keep Unrestricted where it is set, and use every other level", async () => {
    const kept: [string, string, unknown, string?][] = [
      ["PATCH", "/api/settings", { autonomy: { default: "unrestricted" } }, "unrestricted"],
      ["POST", "/api/sessions", start("open")],
      ["POST", "/api/sessions", start("follows"), "unrestricted"],
      ["POST", "/api/sessions", { projectId: "open" }],
      ["PATCH", "/api/sessions/open", UNRESTRICTED],
      ["PATCH", "/api/projects/open", UNRESTRICTED],
      ["PATCH", "/api/projects/follows", { autonomy: null }, "unrestricted"],
      ["POST", "/api/conflicts/open/resolve", { resolution: "wait", start: start("plain") }],
      ["POST", "/api/conflicts/plain/resolve", { resolution: "skip" }],
      ["PATCH", "/api/projects/plain", { name: "x" }, "unrestricted"],
    ];
    for (const autonomy of ["read_only", "supervised", "auto", "full"]) {
      kept.push(["PATCH", "/api/settings", { autonomy: { default: autonomy } }, "unrestricted"]);
      kept.push(["POST", "/api/sessions", start("plain", autonomy)]);
      kept.push(["PATCH", "/api/sessions/open", { autonomy }]);
      kept.push(["PATCH", "/api/projects/open", { autonomy }]);
    }
    for (const [method, path, body, level] of kept) {
      const res = await call(method, path, body, PHONE, level);
      expect(res, `${method} ${path} ${JSON.stringify(body)}`).toEqual({
        status: 200,
        body: { got: body },
      });
    }
  });

  it("keeps a project on its own level from following an Unrestricted default remotely", async () => {
    const body = { autonomy: null };
    const at = (peer: string, level: string) =>
      call("PATCH", "/api/projects/plain", body, peer, level);
    expect((await at(PHONE, "unrestricted")).status).toBe(403);
    expect((await at(HERE, "unrestricted")).status).toBe(200);
    expect((await at(PHONE, "auto")).status).toBe(200);
  });

  it("reads patches and settings defensively", () => {
    expect(changesThisComputerSettings(undefined, current)).toBe(false);
    expect(changesThisComputerSettings([], current)).toBe(false);
    expect(changesThisComputerSettings({ worktrees: null }, current)).toBe(false);
    // Before the sync most keys don't exist: a value where there was none is a change.
    expect(changesThisComputerSettings({ worktrees: { retireBranches: true } }, {})).toBe(true);
  });
});
