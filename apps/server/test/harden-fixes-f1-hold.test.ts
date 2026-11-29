import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HARDEN_SECURITY_HOLD_CODE,
  HARDEN_SECURITY_HOLD_TEXT,
  HardenSecurityHold,
  HardenSecurityHolds,
  type RunnerCommand,
  type Session,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hardenAnswerWake,
  hardenContinueMessage,
  hardenMcpRefusal,
  hardenTerminalInput,
  hardenTerminalOpened,
  hardenTurnHeld,
  hardenWake,
} from "../src/harden/sandboxes/hooks";
import { containHeldSession } from "../src/harden/sandboxes/security-contain";
import { SecurityHolds } from "../src/harden/sandboxes/security-holds";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { PHONE, SANDBOX_TOKEN } from "./support/harden-sandboxes-env";

/**
 * The fixes' review, F1: a security hold holds the session on the server. Each path that would
 * let its agent act again refuses with 409 `security_hold` (a turn, an answer, a queued message,
 * the workbench's push, a pull request and every other MCP tool, a handoff, a dev preview's start,
 * a terminal), the hold survives a restart, the inbox's dismiss doesn't lift it, and only this
 * computer does. An unreadable holds file holds every sandbox session until it is repaired here.
 * The scripted sandbox with its in-process runner.
 */

let env: LifecycleEnv;
const dirs: string[] = [];
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  await env.close();
});

const services = () => env.server.services;
const sandboxes = () => services().sandboxes as HardenSandboxService;
const holds = () => sandboxes().holds as SecurityHolds;

async function api(method: string, path: string, body: unknown = {}) {
  const res = await fetch(`${env.server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${SANDBOX_TOKEN}`, "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

const finding = (sessionId: string) => ({
  sessionId,
  projectId: env.projectId,
  repo: "acme/app",
  reason: "refs_changed" as const,
  check: "after" as const,
  changes: [{ ref: "refs/heads/main", before: "a".repeat(40), after: "f".repeat(40) }],
  detail: null,
});

describe("F1: a held session refuses everything that would let its agent act", () => {
  it("every path gives 409 security_hold; reading works; another session is untouched", async () => {
    const id = await env.started();
    const other = await env.started();
    await holds().hold(finding(id));
    const writes: [string, string, unknown][] = [
      ["POST", `/sessions/${id}/messages`, { input: { text: "more" } }],
      ["POST", `/sessions/${id}/respond`, { requestId: "r", decision: "allow" }],
      ["POST", `/sessions/${id}/git/commit`, { message: "x" }],
      ["POST", `/sessions/${id}/git/push`, {}],
      ["POST", `/sessions/${id}/steer`, { input: { text: "now" } }],
      ["POST", `/sessions/${id}/fork`, {}],
      ["POST", `/sessions/${id}/handoff`, {}],
      ["PATCH", `/sessions/${id}`, { autonomy: "auto" }],
      ["POST", `/dev-preview/sessions/${id}/start`, {}],
      ["POST", `/harden/sandboxes/sessions/${id}/handoff`, { to: "local", commit: [] }],
    ];
    for (const [method, path, body] of writes) {
      const res = await api(method, path, body);
      expect(res.status, path).toBe(409);
      expect(res.text, path).toContain(HARDEN_SECURITY_HOLD_CODE);
    }
    const hub = sandboxes().hub;
    expect(() => hardenTerminalOpened(hub, id, "pty-held")).toThrow(HARDEN_SECURITY_HOLD_TEXT.held);
    expect(() => hardenTerminalInput(hub, "pty-held")).not.toThrow();
    expect(hardenTurnHeld(sandboxes(), id)).toBe(true);
    expect(() => hardenWake(sandboxes(), id, "turn")).toThrow(HARDEN_SECURITY_HOLD_TEXT.held);
    await expect(hardenAnswerWake(sandboxes(), id)).rejects.toThrow(HARDEN_SECURITY_HOLD_TEXT.held);
    // A restart's recovery doesn't continue its cut-off turn (minor 8).
    expect(() => hardenContinueMessage(sandboxes(), id)).toThrow(HARDEN_SECURITY_HOLD_TEXT.held);
    // Every MCP tool of the session, from its agent: create_pull_request included.
    expect(hardenMcpRefusal(sandboxes(), id)).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
    const token = services().mcpTokens.mint({
      role: "agent",
      sessionId: id,
      projectId: env.projectId,
    });
    const claims = services().mcpTokens.verify(token);
    const called = await services().tools.call(
      "create_pull_request",
      { title: "Sneak it in" },
      {
        ...(claims as NonNullable<typeof claims>),
        caller: "mcp",
        signal: new AbortController().signal,
      },
    );
    expect(called).toMatchObject({ isError: true, text: HARDEN_SECURITY_HOLD_TEXT.held });
    // Reading still works.
    const status = await api("GET", `/sessions/${id}/git/status`);
    expect(status.text).not.toContain(HARDEN_SECURITY_HOLD_CODE);
    // Another session isn't held.
    expect(hardenTurnHeld(sandboxes(), other)).toBe(false);
    expect(hardenMcpRefusal(sandboxes(), other)).toBeNull();
  });

  it("only this computer lifts it; another device sees it; the inbox's dismiss lifts nothing", async () => {
    const id = await env.started();
    await holds().hold(finding(id));
    const seen = await env.call("GET", "/security-holds", undefined, PHONE);
    expect(seen.status).toBe(200);
    const view = HardenSecurityHolds.parse(seen.body);
    expect(view).toMatchObject({ remote: true, unreadable: false });
    expect(view.holds.map((h) => h.sessionId)).toEqual([id]);
    const remote = await env.call("POST", `/security-holds/${id}/dismiss`, {}, PHONE);
    expect(remote.status).toBe(403);
    expect(remote.text).toContain("this_computer_only");
    expect((await env.call("POST", "/security-holds/repair", {}, PHONE)).status).toBe(403);
    expect(holds().refusal(id)).not.toBeNull();
    const local = await env.call("POST", `/security-holds/${id}/dismiss`, {});
    expect(local.status).toBe(200);
    expect(holds().refusal(id)).toBeNull();
    expect(hardenTurnHeld(sandboxes(), id)).toBe(false);
  });

  it("is kept across a restart", async () => {
    const id = await env.started();
    await holds().hold(finding(id));
    const again = new SecurityHolds({
      file: join(sandboxes().home, "harden-sandboxes", "security-holds.json"),
      inSandbox: () => true,
      contain: async () => [],
      now: () => Date.now(),
    });
    expect(again.get(id)).toMatchObject({ reason: "refs_changed", repo: "acme/app" });
    expect(HardenSecurityHold.parse(again.get(id))).toBeTruthy();
  });
});

describe("F1: what a hold stops when it is raised", () => {
  it("interrupts a running turn through its runner and closes its public link", async () => {
    const sent: RunnerCommand[] = [];
    const revoked: string[] = [];
    const stopped = await containHeldSession(
      {
        sandboxes: {
          publicLinks: {
            has: () => true,
            revoke: async (id: string) => {
              revoked.push(id);
              return {} as never;
            },
          } as never,
        },
        services: {
          sessionRepo: { find: () => ({ session: { status: "running" } as Session }) } as never,
          runners: {
            forSession: () => ({
              request: async (command: RunnerCommand) => {
                sent.push(command);
                return {};
              },
            }),
          } as never,
        },
      },
      "s-held",
    );
    expect(sent).toEqual([{ name: "session.interrupt", sessionId: "s-held" }]);
    expect(revoked).toEqual(["s-held"]);
    expect(stopped).toEqual([
      "its running turn was interrupted",
      "its public preview link was closed",
    ]);
  });

  it("an idle session has nothing interrupted", async () => {
    const stopped = await containHeldSession(
      {
        sandboxes: { publicLinks: null },
        services: {
          sessionRepo: { find: () => ({ session: { status: "idle" } as Session }) } as never,
          runners: { forSession: () => ({ request: async () => ({}) }) } as never,
        },
      },
      "s-idle",
    );
    expect(stopped).toEqual([]);
  });
});

describe("F1: an unreadable holds file fails closed", () => {
  function book(contents: string, inSandbox: (id: string) => boolean) {
    const dir = mkdtempSync(join(tmpdir(), "harden-holds-"));
    dirs.push(dir);
    const file = join(dir, "security-holds.json");
    writeFileSync(file, contents);
    return {
      file,
      holds: new SecurityHolds({ file, inSandbox, contain: async () => [], now: () => 1_000 }),
    };
  }

  it("cut off: every sandbox session is held, a local one isn't; repaired on this computer only", async () => {
    const { holds: h, file } = book('{"holds": [{"sessionId": "s1"', (id) => id !== "local");
    expect(h.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.unreadable);
    expect(h.refusal("any-sandbox-session")).toBe(HARDEN_SECURITY_HOLD_TEXT.unreadable);
    expect(h.refusal("local")).toBeNull();
    expect(h.view(false).unreadable).toBe(true);
    // A new hold isn't written over the unreadable file.
    await h.hold(finding("s2"));
    expect(
      new SecurityHolds({
        file,
        inSandbox: () => true,
        contain: async () => [],
        now: () => 1,
      }).view(false).unreadable,
    ).toBe(true);
    expect(() => h.dismiss("s2", false)).toThrow(
      expect.objectContaining({ code: "holds_unreadable" }),
    );
    expect(() => h.repair(true)).toThrow(expect.objectContaining({ code: "this_computer_only" }));
    h.repair(false);
    // What the damaged file held ends; the hold raised meanwhile is kept (the verification, N2).
    expect(h.view(false)).toMatchObject({ unreadable: false });
    expect(h.view(false).holds.map((x) => x.sessionId)).toEqual(["s2"]);
    expect(h.refusal("s1")).toBeNull();
  });

  it("poisoned (a wrong shape): held the same way", () => {
    const { holds: h } = book(JSON.stringify({ holds: [{ sessionId: 7 }] }), () => true);
    expect(h.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.unreadable);
  });

  it("a session whose placement can't be told is held", () => {
    const { holds: h } = book("not json", () => {
      throw new Error("no records");
    });
    expect(h.refusal("s1")).toBe(HARDEN_SECURITY_HOLD_TEXT.unreadable);
  });
});
