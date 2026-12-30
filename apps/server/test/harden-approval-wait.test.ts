import {
  agentEventToNewEvent,
  type Item,
  type RespondRequest,
  type RunnerCommandName,
  type RunnerCommandOf,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestInboxId } from "../src/events/reducer/items";
import { RunnerCommandError } from "../src/runner/client";
import { FACTORY_STARTER } from "../src/services/factory/sessions";
import { UNATTENDED_APPROVAL } from "../src/services/factory/unattended";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import type { SessionLauncher } from "../src/services/sessions/launcher";
import { Outbox } from "../src/services/sessions/outbox";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import { UnwatchedApprovals } from "../src/services/sessions/unwatched-approvals";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/** Approval cards stay open while their session is alive, and a late answer still counts. */

let env: GithubEnv;
let sessions: SessionService;
/** What `session.respond` does on the runner: throw this, or take the answer (null). */
let respondError: Error | null;
/** What `session.send` does on the runner: throw this, or take the message (null). */
let sendError: Error | null;
let sent: string[];
let responded: RespondRequest["response"][];

const GONE = new RunnerCommandError("unknown_request", "Unknown request req-1");

beforeEach(() => {
  env = createGithubEnv();
  respondError = null;
  sendError = null;
  sent = [];
  responded = [];
  const runner = {
    isConnected: () => true,
    providers: () => [],
    request: (async (command: RunnerCommandOf<RunnerCommandName>) => {
      if (command.name === "session.respond") {
        if (respondError) throw respondError;
        responded.push(command.response);
      }
      if (command.name === "session.send") {
        if (sendError) throw sendError;
        sent.push(command.input.text);
      }
      return {};
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;
  sessions = new SessionService({
    repo: env.repo,
    store: env.store,
    inbox: env.inbox,
    projects: { get: () => env.githubProject },
    runner,
    outbox: new Outbox(env.db.db, env.store),
    questions: { respond: async () => false },
    launcher: { fail: vi.fn(), resume: vi.fn() } as unknown as SessionLauncher,
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
  } as unknown as SessionServiceDeps);
});

afterEach(async () => {
  vi.useRealTimers();
  await env.close();
});

const APPROVAL: Item = {
  id: "i-1",
  kind: "approval_request",
  status: "in_progress",
  requestId: "req-1",
  action: "git_destructive",
  title: "Delete a branch",
  command: "git branch -D old",
  options: ["allow_once", "deny"],
};
const FORM: Item = {
  id: "i-1",
  kind: "user_question",
  status: "in_progress",
  requestId: "req-1",
  mcpServer: "deploy",
  questions: [
    { id: "q1", question: "Where?", options: [], multiSelect: false, allowFreeText: true },
  ],
};

/** A running session whose turn waits on `item`. */
function waiting(item: Item, patch: Parameters<GithubEnv["addSession"]>[0] = {}): Session {
  const session = env.addSession({ rootThreadId: "t1", status: "running", ...patch });
  const at = { threadId: "t1", turnId: "u1" };
  env.store.append([
    agentEventToNewEvent(session.id, { type: "turn.started", ...at }),
    agentEventToNewEvent(session.id, { type: "item.started", ...at, item }),
  ]);
  return session;
}

/** The turn was cut off by a restart, which closes the card. */
const cutOff = (id: string) =>
  env.store.append([
    agentEventToNewEvent(id, {
      type: "turn.interrupted",
      threadId: "t1",
      turnId: "u1",
      reason: "runner_restart",
    }),
  ]);

const card = (id: string) => env.inbox.find(requestInboxId(id, "i-1"));
const answer = (decision: "allow_once" | "deny", message?: string): RespondRequest => ({
  requestId: "req-1",
  response: { kind: "approval", decision, ...(message ? { message } : {}) },
});

describe("an approval of a session nobody watches", () => {
  function watch(mode: "assisted" | "dark_factory") {
    vi.useFakeTimers();
    const service = new UnwatchedApprovals({
      store: env.store,
      repo: env.repo,
      projects: {
        get: () => ({ ...env.githubProject, autonomyMode: mode }),
      } as unknown as ProjectService,
      inbox: env.inbox,
      respond: (id, req) => sessions.respond(id, req),
    });
    service.start();
    return service;
  }

  it("stays open for days, and its answer reaches the request that waited", async () => {
    const service = watch("assisted");
    const session = waiting(APPROVAL, { startedBy: { kind: "pm", id: "pm-1" } });
    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
    expect(card(session.id)?.status).toBe("open");
    expect(responded).toEqual([]);

    await sessions.respond(session.id, answer("allow_once"));
    expect(responded).toEqual([{ kind: "approval", decision: "allow_once" }]);
    expect(card(session.id)?.status).toBe("resolved");
    expect(sent).toEqual([]);
    service.stop();
  });

  it("is still denied at once in a dark factory", async () => {
    const service = watch("dark_factory");
    waiting(APPROVAL, { startedBy: FACTORY_STARTER });
    await vi.advanceTimersByTimeAsync(0);
    expect(responded).toEqual([
      { kind: "approval", decision: "deny", message: UNATTENDED_APPROVAL, decidedBy: "policy" },
    ]);
    service.stop();
  });
});

describe("an answer whose request is gone", () => {
  it("resumes the session with an approval, and records it once", async () => {
    const session = waiting(APPROVAL);
    cutOff(session.id);
    respondError = GONE;
    await sessions.respond(session.id, answer("allow_once"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("was approved");
    expect(sent[0]).toContain("$ git branch -D old");
    expect(env.repo.item(session.id, "i-1")?.item).toMatchObject({
      status: "completed",
      decision: "allow_once",
      decidedBy: "user",
    });

    await expect(sessions.respond(session.id, answer("deny"))).rejects.toThrow("already answered");
    expect(sent).toHaveLength(1);
  });

  it("can be given again when it couldn't be sent, and two at once send one", async () => {
    const session = waiting(APPROVAL);
    cutOff(session.id);
    respondError = GONE;
    sendError = new RunnerCommandError("runner_unavailable", "Runner is not connected");
    await expect(sessions.respond(session.id, answer("allow_once"))).rejects.toThrow();
    expect(env.repo.item(session.id, "i-1")?.item).not.toHaveProperty("decision");

    sendError = null;
    const both = await Promise.allSettled([
      sessions.respond(session.id, answer("allow_once")),
      sessions.respond(session.id, answer("deny")),
    ]);
    expect(both.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("was approved");
  });

  it("passes on a denial with its note", async () => {
    const session = waiting(APPROVAL);
    cutOff(session.id);
    respondError = new RunnerCommandError("unknown_session", "Not running");
    await sessions.respond(session.id, answer("deny", "Keep that branch"));
    expect(sent[0]).toContain("was denied");
    expect(sent[0]).toContain("Keep that branch");
    expect(sent[0]).toContain("Don't do it.");
  });

  it("closes the card and queues the answer while the cut-off turn still counts as running", async () => {
    const session = waiting(APPROVAL);
    respondError = GONE;
    await sessions.respond(session.id, answer("allow_once"));
    expect(card(session.id)?.status).toBe("resolved");
    expect(sent).toEqual([]);
    expect(sessions.hasOutbox(session.id)).toBe(true);
  });

  it("is refused for a stopped session, an MCP form and any other runner error", async () => {
    const stopped = waiting(APPROVAL);
    env.repo.update(stopped.id, (s) => ({ ...s, status: "stopped" }));
    respondError = GONE;
    await expect(sessions.respond(stopped.id, answer("allow_once"))).rejects.toThrow();

    const form = waiting(FORM);
    cutOff(form.id);
    const data: RespondRequest = {
      requestId: "req-1",
      response: { kind: "answer", answers: { q1: ["production"] } },
    };
    await expect(sessions.respond(form.id, data)).rejects.toThrow();

    const away = waiting(APPROVAL);
    respondError = new RunnerCommandError("runner_unavailable", "Runner is not connected");
    await expect(sessions.respond(away.id, answer("allow_once"))).rejects.toThrow();
    expect(card(away.id)?.status).toBe("open");
    expect(sent).toEqual([]);
  });
});
