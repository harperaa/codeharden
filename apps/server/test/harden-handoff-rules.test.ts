import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffOptions,
  ListHardenHandoffChanges,
  NO_CLOUD_USAGE,
  type Project,
  type Session,
  StartHardenHandoff,
} from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { hardenHandoffBrief } from "../src/harden/sandboxes/handoff/brief";
import { HardenHandoffs } from "../src/harden/sandboxes/handoff/handoff";
import { startContinuation, takeContinuation } from "../src/harden/sandboxes/handoff/start-new";
import type { AppServices } from "../src/services/container";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { SANDBOX_TOKEN } from "./support/harden-sandboxes-env";
import { runThisMonth } from "./support/month-run";

/**
 * Cloud sandboxes phase C10, the rules: every refusal comes before anything is committed, pushed
 * or started (a PM chat, a running turn, a project not on GitHub, the placement, the provider's
 * sign-in, the spending and concurrency caps); uncommitted work is never dropped; a failed push
 * or start leaves the old session usable; one handoff at a time; the brief carries no secret; no
 * agent tool starts one. The scripted backend with its real in-process runner; no home runner,
 * so a start "on this computer" fails here, which is what the start-failure test needs.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
const handoffs = () => env.sandboxes.handoffs as HardenHandoffs;
const req = (to: string, uncommitted?: "commit") =>
  StartHardenHandoff.parse({ to, ...(uncommitted ? { uncommitted } : {}) });
/** The dialog's default: every listed path but the credential-looking ones, confirmed. */
async function confirmed(id: string, to: string) {
  const listed = await handoffs().changes(id, ListHardenHandoffChanges.parse({ to }));
  return StartHardenHandoff.parse({
    to,
    uncommitted: "commit",
    fingerprint: listed.fingerprint,
    paths: listed.files.filter((f) => !f.credential).map((f) => f.path),
  });
}
const bare = () =>
  git(env.server.services.sessionRepo.get(sessionId).cwd, "remote", "get-url", "origin");
let sessionId: string;

/** A session in a scripted sandbox, its clone ready to commit. */
async function sandboxed(): Promise<{ id: string; cwd: string }> {
  sessionId = await env.started();
  const cwd = env.server.services.sessionRepo.get(sessionId).cwd;
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "test@example.com");
  return { id: sessionId, cwd };
}

/**
 * A handoff service that sees the session (and its project) as `tweak` says, as if it ran on
 * this computer: so the target can be the scripted sandbox and its checks run.
 */
function seenAs(tweak: (s: Session) => Partial<Session>, project?: Partial<Project>) {
  const real = env.server.services;
  const alias = randomUUID();
  const repo = new Proxy(real.sessionRepo, {
    get(target, prop) {
      if (prop === "get") {
        return (id: string) => {
          const s = target.get(id);
          return { ...s, id: alias, runnerId: null, ...tweak(s) };
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const projects = new Proxy(real.projects, {
    get(target, prop) {
      if (prop === "get") return (id: string) => ({ ...target.get(id), ...project });
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const services = new Proxy(real, {
    get(target, prop) {
      if (prop === "sessionRepo") return repo;
      if (prop === "projects") return projects;
      return Reflect.get(target, prop);
    },
  }) as AppServices;
  return new HardenHandoffs({ sandboxes: env.sandboxes, services });
}

/** Nothing happened: no sandbox made, nothing committed or pushed. */
function untouched(cwd: string, head: string) {
  expect(fakeSandboxCloud.calls.filter((c) => c.startsWith("create"))).toEqual([]);
  expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
  expect(git(cwd, "status", "--porcelain")).not.toBe("");
  const branch = env.server.services.sessionRepo.get(sessionId).branch ?? "";
  expect(() => git(bare(), "rev-parse", "--verify", `refs/heads/${branch}`)).toThrow();
}

describe("refusals come before anything happens", () => {
  it("each check the target's start makes refuses first, with its reason", async () => {
    const { cwd } = await sandboxed();
    writeFileSync(join(cwd, "draft.txt"), "work in progress\n");
    const head = git(cwd, "rev-parse", "HEAD");
    fakeSandboxCloud.calls = [];
    const refusals: [string, HardenHandoffs, RegExp][] = [
      ["a PM chat", seenAs(() => ({ role: "pm" })), /can't be handed over/],
      ["a running turn", seenAs(() => ({ status: "running" })), /turn is running/],
      [
        "a project not on GitHub",
        seenAs(() => ({}), { kind: "local" } as Partial<Project>),
        /on GitHub/,
      ],
      [
        "a provider without a sign-in for sandboxes",
        seenAs(() => ({ provider: "fake-keyed" })),
        /sign/i,
      ],
    ];
    for (const [what, service, reason] of refusals) {
      await expect(service.start(sessionId, req("fake-sandbox", "commit")), what).rejects.toThrow(
        reason,
      );
    }
    // The backend turned off (the placement), and its spending cap reached.
    await env.settings({ enabled: false });
    await expect(
      seenAs(() => ({})).start(sessionId, req("fake-sandbox", "commit")),
    ).rejects.toMatchObject({ status: 409 });
    await env.settings({ monthlyCapUsd: 1 });
    const { startedAt: start, endedAt: end } = runThisMonth(env.now(), 2 * MIN, MIN);
    env.sandboxes.ledger.book({
      runId: `elsewhere:${start}`,
      backend: "fake-sandbox",
      sandbox: "elsewhere",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      startedAt: start,
      endedAt: end,
      memoryMb: 1024,
      region: null,
      boundHourlyUsd: null,
      usage: { ...NO_CLOUD_USAGE, activeCpuMs: 11 * 60 * MIN },
      reportedCostUsd: null,
      created: false,
    });
    const options = await seenAs(() => ({})).options(sessionId);
    expect(options.targets.find((t) => t.backend === "fake-sandbox")).toMatchObject({
      available: false,
    });
    await expect(
      seenAs(() => ({})).start(sessionId, req("fake-sandbox", "commit")),
    ).rejects.toThrow(/spending|cap/i);
    untouched(cwd, head);
  });

  it("the concurrency cap refuses too (admit's slot is given back after a check)", async () => {
    const { cwd } = await sandboxed();
    writeFileSync(join(cwd, "draft.txt"), "x\n");
    const head = git(cwd, "rev-parse", "HEAD");
    await env.settings({ concurrency: 1 });
    fakeSandboxCloud.calls = [];
    await expect(
      seenAs(() => ({})).start(sessionId, req("fake-sandbox", "commit")),
    ).rejects.toThrow(/running|cap|wait/i);
    untouched(cwd, head);
    await env.settings({ concurrency: 2 });
    const options: HardenHandoffOptions = await seenAs(() => ({})).options(sessionId);
    expect(options.targets.find((t) => t.backend === "fake-sandbox")?.available).toBe(true);
    expect(env.sandboxes.capacity.tryHold("fake-sandbox", "probe", 2)).toBe(true);
  });

  it("uncommitted work: refused unless the person says commit, and then never dropped", async () => {
    const { id, cwd } = await sandboxed();
    writeFileSync(join(cwd, "draft.txt"), "work in progress\n");
    const head = git(cwd, "rev-parse", "HEAD");
    fakeSandboxCloud.calls = [];
    await expect(handoffs().start(id, req("local"))).rejects.toMatchObject({
      status: 409,
      code: "uncommitted_changes",
    });
    untouched(cwd, head);
    expect(env.server.services.sessionRepo.get(id).archivedAt).toBeNull();
  });
});

describe("failures leave the old session usable", () => {
  it("a failed push keeps the wip commit and the session as it was", async () => {
    const { id, cwd } = await sandboxed();
    writeFileSync(join(cwd, "draft.txt"), "work in progress\n");
    const origin = bare();
    const confirm = await confirmed(id, "local");
    renameSync(origin, `${origin}-gone`);
    try {
      await expect(handoffs().start(id, confirm)).rejects.toMatchObject({
        status: 502,
        code: "handoff_push_failed",
      });
    } finally {
      renameSync(`${origin}-gone`, origin);
    }
    expect(git(cwd, "log", "-1", "--format=%s")).toMatch(/^wip: /);
    expect(git(cwd, "status", "--porcelain")).toBe("");
    expect(env.server.services.sessionRepo.get(id).archivedAt).toBeNull();
    expect(() => handoffs().assertWritable(id)).not.toThrow();
    expect((await handoffs().options(id)).blocked).toBeNull();
  });

  it("a failed start doesn't make the old session read-only; one handoff at a time", async () => {
    const { id, cwd } = await sandboxed();
    writeFileSync(join(cwd, "draft.txt"), "x\n");
    // Nothing runs "on this computer" here (no home runner): the new session's start fails.
    const confirm = await confirmed(id, "local");
    const first = handoffs().start(id, confirm);
    await expect(handoffs().start(id, confirm)).rejects.toMatchObject({
      code: "handoff_in_flight",
    });
    await expect(first).rejects.toMatchObject({ status: 502, code: "handoff_start_failed" });
    // The branch was pushed (the commit is kept); the old session works on.
    const branch = env.server.services.sessionRepo.get(id).branch ?? "";
    expect(git(bare(), "rev-parse", `refs/heads/${branch}`)).toBe(git(cwd, "rev-parse", "HEAD"));
    expect(env.server.services.sessionRepo.get(id).archivedAt).toBeNull();
    expect(() => handoffs().assertWritable(id)).not.toThrow();
    const options = await handoffs().options(id);
    expect(options).toMatchObject({ blocked: null, inFlight: false, continuedAs: null });
  });
});

describe("the brief and who may start one", () => {
  it("the brief says it isn't a move and carries no credential or secret-looking string", async () => {
    const known = "fake-stored-key-9f8e7d6c5b4a39281706";
    const id = await env.started({
      input: {
        text: `Fix login. My key is sk-ant-api03-${"A".repeat(40)} and the token ghp_${"b".repeat(36)}; also ${known}.`,
        attachments: [],
      },
    });
    const brief = await hardenHandoffBrief({
      repo: env.server.services.sessionRepo,
      source: env.server.services.sessionRepo.get(id),
      providerName: "Fake",
      from: "Scripted sandboxes",
      to: "this computer",
      branch: "codeden/fix-login",
      wipCommitted: true,
      known: [known],
    });
    expect(brief).toContain("Continued from Scripted sandboxes on this computer");
    expect(brief).toContain(HARDEN_HANDOFF_TEXT.notAMove);
    expect(brief).toContain("wip:");
    expect(brief).toContain("Fix login");
    for (const secret of [known, `sk-ant-api03-${"A".repeat(40)}`, `ghp_${"b".repeat(36)}`]) {
      expect(brief).not.toContain(secret);
    }
  });

  it("the new session keeps who started the work, before it runs, and so its limits", async () => {
    const id = await env.started();
    const { sessionRepo, projects } = env.server.services;
    const source = sessionRepo.get(id);
    // The start itself is scripted: the session that already runs stands in for the new one.
    const continued = async (from: Partial<Session>) => {
      sessionRepo.update(id, (s) => ({ ...s, forkedFrom: null }));
      const start = async (req: object) => {
        takeContinuation(req)?.(id);
        return { status: "started", sessionId: id };
      };
      const services = { sessionRepo, sessions: { start } } as unknown as AppServices;
      const work = { ...source, id: "old", ...from };
      await startContinuation(
        services,
        work,
        projects.get(env.projectId),
        "local",
        "here",
        "Go on",
      );
      return sessionRepo.get(id).forkedFrom;
    };
    const raise = () =>
      fetch(`${env.server.url}/api/sessions/${id}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${SANDBOX_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ autonomy: "unrestricted" }),
      });

    expect(await continued({ startedBy: { kind: "user" } })).toBeNull();
    expect((await raise()).status).toBe(200);

    const factory = { kind: "pm", id: "factory" } as const;
    const kept = { sessionId: "old", kind: "handoff", startedBy: factory };
    expect(await continued({ startedBy: factory })).toMatchObject(kept);
    expect((await raise()).status).toBeGreaterThanOrEqual(400);
    // Handed on once more: the work is still the factory's.
    const again = {
      startedBy: { kind: "user" as const },
      forkedFrom: sessionRepo.get(id).forkedFrom,
    };
    expect(await continued(again)).toMatchObject(kept);
  });

  it("no agent tool hands a session over, and the route takes no session's token", async () => {
    const { id } = await sandboxed();
    const token = env.server.services.mcpTokens.mint({
      role: "agent",
      sessionId: id,
      projectId: env.projectId,
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${env.server.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names.filter((n) => /handoff|hand_over|continue_on|move_session/i.test(n))).toEqual(
        [],
      );
    } finally {
      await client.close();
    }
    const res = await fetch(`${env.server.url}/api/harden/sandboxes/sessions/${id}/handoff`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ to: "local", uncommitted: "commit" }),
    });
    expect(res.status).toBe(401);
    expect(env.server.services.sessionRepo.get(id).archivedAt).toBeNull();
  });
});
