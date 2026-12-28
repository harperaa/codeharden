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

function app() {
  return new Hono()
    .onError((e, c) => errorResponse(e, c))
    .use(
      "*",
      hardenThisComputer(() => current),
    )
    .patch("/api/settings", async (c) => c.json({ got: await c.req.json() }))
    .post("/api/execution/storage", (c) => c.json({ ok: true }))
    .post("/api/setup/cli-updates", (c) => c.json({ ok: true }))
    .post("/api/setup/complete", (c) => c.json({ ok: true }))
    .get("/api/tutorial", (c) => c.json({ ok: true }))
    .post("/api/tutorial/open", (c) => c.json({ ok: true }))
    .post("/api/tutorial/answer", (c) => c.json({ ok: true }));
}

async function call(method: string, path: string, body: unknown, peer: string) {
  const res = await app().request(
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

  it("reads patches and settings defensively", () => {
    expect(changesThisComputerSettings(undefined, current)).toBe(false);
    expect(changesThisComputerSettings([], current)).toBe(false);
    expect(changesThisComputerSettings({ worktrees: null }, current)).toBe(false);
    // Before the sync most keys don't exist: a value where there was none is a change.
    expect(changesThisComputerSettings({ worktrees: { retireBranches: true } }, {})).toBe(true);
  });
});
