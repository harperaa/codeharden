import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { StartSessionRequest, StartSessionResponse } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { projects, sessions } from "../src/db/schema";
import {
  HARDEN_UNRESTRICTED_CODE,
  HARDEN_UNRESTRICTED_REFUSED,
  hardenAtMostFull,
  hardenLevel,
  hardenLevelMeta,
  hardenRawSettingsLevel,
  hardenRefuseLevel,
  hardenUnrestrictedRefused,
} from "../src/harden/unrestricted";
import { ServiceError } from "../src/services/errors";
import { SettingsStore } from "../src/settings-store";
import { removeTree } from "./support/remove-tree";

/**
 * CodeHarden does not offer the Unrestricted permission level (`docs/harden/UPSTREAM-DEVIATIONS.md`):
 * saving it is refused, a session asked for it runs at Full, and a stored one reads as Full.
 *
 * The same file runs before and after the sync that brings the level (upstream 0.13.4, #696). Its
 * marker is upstream's confirmation dialog for the level; the parts that need the level in the
 * contracts (a request the schema accepts, upstream's `allowedLevel`) run only once it is there.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const LEVEL_ARRIVED = existsSync(
  join(ROOT, "apps/web/src/components/thread/unrestricted-confirm.tsx"),
);

describe("the guard's own readings", () => {
  it("reads Unrestricted as Full and leaves every other level alone", () => {
    expect(hardenLevel("unrestricted")).toBe("full");
    for (const level of ["read_only", "supervised", "auto", "full", null, undefined]) {
      expect(hardenLevel(level)).toBe(level);
    }
    const row = { id: "s1", autonomy: "unrestricted" };
    expect(hardenAtMostFull(row)).toEqual({ id: "s1", autonomy: "full" });
    const kept = { id: "s2", autonomy: "auto" };
    expect(hardenAtMostFull(kept)).toBe(kept);
  });

  it("refuses Unrestricted with a 400 and a code of its own, and nothing else", () => {
    let thrown: unknown;
    try {
      hardenRefuseLevel("unrestricted");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect(thrown).toMatchObject({ status: 400, code: HARDEN_UNRESTRICTED_CODE });
    expect((thrown as Error).message).toBe(HARDEN_UNRESTRICTED_REFUSED);
    for (const level of ["full", "auto", undefined, null]) hardenRefuseLevel(level);
    expect(hardenUnrestrictedRefused()).toBe(HARDEN_UNRESTRICTED_REFUSED);
  });

  it("notes a start that asked for Unrestricted, and only such a start", () => {
    expect(hardenLevelMeta("unrestricted")).toEqual({
      hardenLevel: {
        requested: "unrestricted",
        runsAs: "full",
        reason: HARDEN_UNRESTRICTED_REFUSED,
      },
    });
    expect(hardenLevelMeta("full")).toEqual({});
    expect(hardenLevelMeta(undefined)).toEqual({});
  });

  it("reads a raw settings default of Unrestricted as Full and keeps the rest", () => {
    const raw = { autonomy: { default: "unrestricted", other: 1 }, theme: "dark" };
    expect(hardenRawSettingsLevel(raw)).toEqual({
      autonomy: { default: "full", other: 1 },
      theme: "dark",
    });
    const plain = { autonomy: { default: "auto" } };
    expect(hardenRawSettingsLevel(plain)).toBe(plain);
    for (const odd of [undefined, null, "x", [], { autonomy: "unrestricted" }]) {
      expect(hardenRawSettingsLevel(odd)).toBe(odd);
    }
  });
});

describe("the settings file", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "harden-unrestricted-settings-"));
  });
  afterEach(async () => {
    await removeTree(dir);
  });

  it("reads a stored Unrestricted default as Full, keeping the other settings", () => {
    const file = join(dir, "settings.json");
    const stored = { autonomy: { default: "unrestricted" }, appearance: { theme: "light" } };
    writeFileSync(file, JSON.stringify(stored));
    expect(SettingsStore.read(file).autonomy.default).toBe("full");
    expect(SettingsStore.read(file).appearance.theme).toBe("light");
    const store = new SettingsStore(file);
    expect(store.get().autonomy.default).toBe("full");
    expect(store.get().appearance.theme).toBe("light");
    expect(store.reset).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8")).autonomy.default).toBe("full");
  });

  it("refuses to save Unrestricted as the default, and leaves the file as it was", () => {
    const file = join(dir, "settings.json");
    const store = new SettingsStore(file);
    const before = readFileSync(file, "utf8");
    expect(() => store.update({ autonomy: { default: "unrestricted" } } as never)).toThrow(
      HARDEN_UNRESTRICTED_REFUSED,
    );
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(store.update({ autonomy: { default: "full" } }).autonomy.default).toBe("full");
  });
});

/** The parts of the API's answers these tests read. */
interface Body {
  error: { code: string; message: string };
  autonomy: { default: string };
  session: { autonomy: string };
  project: { id: string };
}

describe("through the API", () => {
  const TOKEN = "b".repeat(64);
  let home: string;
  let server: RunningServer;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "harden-unrestricted-api-"));
    mkdirSync(join(home, "user", "work", "app"), { recursive: true });
    server = await startServer({
      port: 0,
      dataDir: join(home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      userHome: join(home, "user"),
    });
  });

  afterEach(async () => {
    await server.close();
    await removeTree(home);
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${server.url}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: () => JSON.parse(text) as Body };
  };

  /** A refusal: 400, and (once the schema accepts the level) the guard's own code. */
  const expectRefused = (res: { status: number; json: () => Body }) => {
    expect(res.status).toBe(400);
    if (LEVEL_ARRIVED) expect(res.json().error.code).toBe(HARDEN_UNRESTRICTED_CODE);
  };

  const addProject = async () => {
    const folder = join(home, "user", "work", "app");
    const res = await call("POST", "/projects", { source: { type: "local", path: folder } });
    return res.json().project.id;
  };

  const startSession = async (projectId: string, body: Record<string, unknown> = {}) => {
    const res = await call("POST", "/sessions", { projectId, input: { text: "hi" }, ...body });
    const start = StartSessionResponse.parse(res.json());
    if (start.status !== "started") throw new Error("expected started");
    await server.services.sessions.launching.get(start.sessionId);
    return start.sessionId;
  };

  it("refuses Unrestricted as the Settings default and keeps the default", async () => {
    const before = (await call("GET", "/settings")).json().autonomy.default;
    const res = await call("PATCH", "/settings", { autonomy: { default: "unrestricted" } });
    expect(res.status).toBe(400);
    expect(res.json().error.code).toBe(HARDEN_UNRESTRICTED_CODE);
    expect(res.json().error.message).toBe(HARDEN_UNRESTRICTED_REFUSED);
    expect((await call("GET", "/settings")).json().autonomy.default).toBe(before);
  });

  it("refuses Unrestricted as a project's level, on create and on update", async () => {
    const folder = join(home, "user", "work", "other");
    mkdirSync(folder, { recursive: true });
    const created = await call("POST", "/projects", {
      source: { type: "local", path: folder },
      autonomy: "unrestricted",
    });
    expectRefused(created);
    const id = await addProject();
    expectRefused(await call("PATCH", `/projects/${id}`, { autonomy: "unrestricted" }));
    expect(server.services.projects.get(id).autonomy).toBeNull();
    expect((await call("PATCH", `/projects/${id}`, { autonomy: "full" })).status).toBe(200);
  });

  it("refuses changing a session to Unrestricted", async () => {
    const sessionId = await startSession(await addProject());
    expectRefused(await call("PATCH", `/sessions/${sessionId}`, { autonomy: "unrestricted" }));
    expect(server.services.sessionRepo.get(sessionId).autonomy).not.toBe("unrestricted");
  });

  it("reads a stored Unrestricted level as Full, for a session and a project", async () => {
    const projectId = await addProject();
    const sessionId = await startSession(projectId);
    const db = server.services.db;
    db.update(sessions).set({ autonomy: "unrestricted" }).where(eq(sessions.id, sessionId)).run();
    db.update(projects).set({ autonomy: "unrestricted" }).where(eq(projects.id, projectId)).run();
    expect(server.services.sessionRepo.get(sessionId).autonomy).toBe("full");
    const detail = await call("GET", `/sessions/${sessionId}`);
    expect(detail.json().session.autonomy).toBe("full");
    expect(server.services.projects.get(projectId).autonomy).toBe("full");
  });

  describe.runIf(LEVEL_ARRIVED)("once the contracts name the level", () => {
    it("starts a session asked for Unrestricted at Full, noting it in the start record", async () => {
      const sessionId = await startSession(await addProject(), { autonomy: "unrestricted" });
      expect(server.services.sessionRepo.get(sessionId).autonomy).toBe("full");
      const meta = server.services.sessionRepo.find(sessionId)?.startMeta;
      expect((meta as { hardenLevel?: unknown } | null)?.hardenLevel).toEqual({
        requested: "unrestricted",
        runsAs: "full",
        reason: HARDEN_UNRESTRICTED_REFUSED,
      });
    });

    it.each([
      { kind: "user" },
      { kind: "pm" },
      { kind: "pm", id: "factory" },
      { kind: "orchestrator" },
      { kind: "automation", id: "a1" },
    ])("starts at Full whoever starts it (%o)", async (startedBy) => {
      const projectId = await addProject();
      // As the factory, a PM, the orchestrator or an automation call it: no route in between.
      const res = await server.services.sessions.start(
        StartSessionRequest.parse({
          projectId,
          startedBy,
          purpose: `Work for ${startedBy.kind}`,
          autonomy: "unrestricted",
          input: { text: "hi" },
        }),
      );
      if (res.status !== "started") throw new Error("expected started");
      await server.services.sessions.launching.get(res.sessionId);
      expect(server.services.sessionRepo.get(res.sessionId).autonomy).toBe("full");
    });

    it("makes upstream's own check refuse the level for every session", async () => {
      // Upstream's `allowedLevel` and `unrestrictedRefused` arrive with the level; the fork's
      // reason goes first in the merge (`docs/harden/UPSTREAM-DEVIATIONS.md`).
      const permissions = (await import("../src/services/sessions/permissions")) as unknown as {
        allowedLevel: (level: string, s: object) => string;
        unrestrictedRefused: (s: object) => string | null;
      };
      const mine = { role: "agent", startedBy: { kind: "user" } };
      expect(permissions.unrestrictedRefused(mine)).toBe(HARDEN_UNRESTRICTED_REFUSED);
      expect(permissions.allowedLevel("unrestricted", mine)).toBe("full");
      expect(permissions.allowedLevel("auto", mine)).toBe("auto");
    });
  });
});
