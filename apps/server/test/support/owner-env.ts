import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  type InboxItem,
  type OwnerGrantCover,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import { type RunningServer, startServer } from "../../src";
import type { AppServices } from "../../src/services/container";
import type { Exec } from "../../src/services/exec";
import { sampleSession } from "../helpers";
import { FakeGithub } from "./fake-github";
import { removeTree } from "./remove-tree";

/**
 * A whole server without a runner, with a project on a fake GitHub, an orchestrator, a PM and an
 * agent session, for the managers' tools that act for the owner. Tools are called through the
 * registry, as an agent's MCP call is.
 */
export interface OwnerEnv {
  server: RunningServer;
  s: AppServices;
  gh: FakeGithub;
  projectId: string;
  /** Answers sent to agents, instead of to a runner. */
  answers: Array<{ sessionId: string; requestId: string; response: unknown; by: string }>;
  /** The owner writes to a manager, whose turn begins. */
  ownerSays: (session: "orc" | "pm", text: string, thisComputer?: boolean) => void;
  /** Something else starts the manager's turn. */
  wakes: (session: "orc" | "pm", from?: "codeden" | "automation") => void;
  /** A live grant of the owner's for the manager, whose turn is then a wake-up. */
  granted: (session: "orc" | "pm", covers: OwnerGrantCover[], everything?: boolean) => string;
  call: (
    session: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }>;
  /** An open card or question of a session, with its inbox item's id. */
  ask: (sessionId: string, item: Record<string, unknown>) => string;
  /** What the owner was told. */
  told: () => InboxItem[];
  close: () => Promise<void>;
}

/** Words of the owner's that give merge, release, settings and approvals, and those for the rest. */
const CARRY_IT = "See this through to the end for me please.";
const NAMING: Partial<Record<OwnerGrantCover, string>> = {
  merge: "Turn on auto-merge.",
  deploy: "Deploy it.",
  protected_areas: "You may change the protected files.",
  budget: "Raise the budget.",
  trusted_authors: "Add @ann to the trusted authors.",
  full_access: "Give the worker Full access.",
};

const exec: Exec = async (command, args) => {
  const ok = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: command,
  });
  if (command === "gh" && args[0] === "auth") return ok("tok-1\n");
  return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
};

export async function createOwnerEnv(): Promise<OwnerEnv> {
  const home = mkdtempSync(join(tmpdir(), "codeden-owner-"));
  const folder = join(home, "user", "widgets");
  mkdirSync(folder, { recursive: true });
  const gh = new FakeGithub();
  const server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: "a".repeat(64),
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    exec,
    userHome: join(home, "user"),
    github: {
      sync: false,
      baseUrl: "https://api.github.test",
      // The fake has no answer for a pull request's labels and a commit's statuses.
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        const labels = /\/issues\/(\d+)\/labels(?:\?|$)/.exec(url);
        if (labels && (init?.method ?? "GET") === "GET") {
          const names = gh.issues.get(Number(labels[1]))?.labels ?? [];
          return Response.json(names.map((name) => ({ name })));
        }
        if (/\/commits\/[^/]+\/statuses(?:\?|$)/.test(url)) return Response.json([]);
        return gh.fetch(input, init);
      },
    },
  });
  const s = server.services;
  const { project } = await s.projects.create({ source: { type: "local", path: folder } } as never);
  const projectId = project.id;
  s.store.append([
    {
      type: "project.updated",
      sessionId: null,
      payload: {
        project: {
          ...s.projects.get(projectId),
          kind: "github",
          github: {
            owner: gh.owner,
            repo: gh.repo,
            remoteUrl: "https://github.com/acme/widgets.git",
            defaultBranch: "main",
          },
        },
      },
    } as never,
  ]);
  const append = (sessionId: string, event: unknown) =>
    s.store.append([agentEventToNewEvent(sessionId, event as AgentEvent)]);
  const add = (id: string, role: Session["role"]) => {
    s.sessionRepo.create(
      {
        ...sampleSession,
        id,
        role,
        projectId: role === "orchestrator" ? null : projectId,
        autonomy: "supervised",
        status: "running",
      },
      { workspaceMode: "repo_root", workspaceFallback: null, forced: null, queuedBehind: [] },
    );
    append(id, { type: "thread.started", thread: { id: "t" } });
    append(id, { type: "turn.started", threadId: "t", turnId: "u" });
  };
  add("orc", "orchestrator");
  add("pm", "pm");
  add("worker", "agent");

  const answers: OwnerEnv["answers"] = [];
  s.sessions.respond = async (sessionId, req, by = "user") => {
    answers.push({ sessionId, requestId: req.requestId, response: req.response, by });
  };

  const { ownerGrants, loops } = s.orchestration;
  const begin = (
    id: string,
    from: "user" | "codeden" | "automation",
    text: string,
    here = true,
  ) => {
    const input: UserInput = {
      text,
      attachments: [],
      ...(from === "user" ? { fromThisComputer: here } : {}),
    };
    const session = s.sessionRepo.get(id);
    ownerGrants.turns.begin(session, from, input, loops.beginTurn(session, from, input)).accepted();
  };
  const ownerSays: OwnerEnv["ownerSays"] = (id, text, here) => begin(id, "user", text, here);
  const wakes: OwnerEnv["wakes"] = (id, from = "codeden") => begin(id, from, "Automatic wake-up");
  const caller = (sessionId: string) => ({
    role: s.sessionRepo.get(sessionId).role,
    caller: "mcp" as const,
    sessionId,
    projectId: s.sessionRepo.get(sessionId).projectId,
  });
  let asked = 0;
  return {
    server,
    s,
    gh,
    projectId,
    answers,
    ownerSays,
    wakes,
    granted: (id, covers, everything = false) => {
      const text = [CARRY_IT, ...covers.flatMap((c) => NAMING[c] ?? [])].join(" ");
      ownerSays(id, text);
      const grant = ownerGrants.create(caller(id), {
        quote: text,
        purpose: "See it through",
        covers,
        projectIds: everything ? null : [projectId],
      });
      wakes(id);
      return grant.id;
    },
    call: async (sessionId, tool, args) => {
      const { text, isError } = await s.tools.call(tool, args, caller(sessionId) as never);
      return { text, isError };
    },
    ask: (sessionId, item) => {
      asked += 1;
      const requestId = `r${asked}`;
      const id = `ask${asked}`;
      const kind = item.kind === "user_question" ? "question" : "approval";
      append(sessionId, {
        type: "item.started",
        threadId: "t",
        turnId: "u",
        item: { id, status: "in_progress", requestId, ...item },
      });
      const now = new Date().toISOString();
      s.inbox.put({
        id: `inbox-${requestId}`,
        kind,
        status: "open",
        priority: "high",
        notify: "needs_you",
        title: "It asks",
        body: null,
        projectId: s.sessionRepo.get(sessionId).projectId,
        sessionId,
        threadId: "t",
        itemId: id,
        requestId,
        issue: null,
        pr: null,
        automationRunId: null,
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
        resolution: null,
      });
      return `inbox-${requestId}`;
    },
    told: () => s.inbox.list({ status: "open" }).filter((i) => i.title.startsWith("Done for you")),
    close: async () => {
      // What the services put off until after an append still reads the database.
      await new Promise((done) => setImmediate(done));
      await server.close();
      await removeTree(home);
    },
  };
}
