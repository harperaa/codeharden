import {
  type AgentEvent,
  agentEventToNewEvent,
  type QueueSender,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { factoryRequests } from "../src/db/schema";
import type { ServerToolContext } from "../src/mcp/define";
import { messagePm } from "../src/mcp/tools/orchestrator/messaging";
import { createIssue } from "../src/mcp/tools/pm/github";
import type { AppServices } from "../src/services/container";
import { DenService } from "../src/services/den/den-service";
import {
  type OrchestrationDeps,
  OrchestrationService,
} from "../src/services/orchestration/orchestration-service";
import type { InputDecorator } from "../src/services/sessions/input-decorator";
import type { SessionService } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Whose idea a work item was (`UserRequests`): from the user's message in the orchestrator's chat,
 * over the PM that is asked and the issue it files, to the item the factory takes in. The real
 * services and tools, with sessions whose turns the test starts and ends.
 */

let env: FactoryEnv;
let orchestration: OrchestrationService;
let issueAuthor: string;
beforeEach(async () => {
  env = createFactoryEnv();
  issueAuthor = "codeden";
  role("orc", "orchestrator");
  role("pm", "pm");
  orchestration = orchestrate();
  await factorySteps(() => env).enable();
});
afterEach(async () => {
  orchestration.stop();
  await env.close();
});

function role(id: string, name: Session["role"]) {
  const projectId = name === "pm" ? env.project.id : null;
  const session = { ...sampleSession, id, role: name, projectId, status: "idle" as const };
  env.repo.create(session, {
    workspaceMode: "repo_root",
    workspaceFallback: null,
    forced: null,
    queuedBehind: [],
  });
  append(id, { type: "thread.started", thread: { id: "t" } });
}

const append = (sessionId: string, event: unknown) =>
  env.store.append([agentEventToNewEvent(sessionId, event as AgentEvent)]);

/** Orchestration as a server start makes it, over the same database and sessions. */
function orchestrate(): OrchestrationService {
  const sessions = {
    setInputDecorator: (d: InputDecorator) => {
      decorate = d;
    },
    send: async (id: string, req: { input: UserInput }, from: QueueSender) => {
      startTurn(id, req.input, from);
      return { status: "sent" };
    },
    isDelivering: () => false,
  } as unknown as SessionService;
  const service = new OrchestrationService({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions,
    projects: env.factory.ctx.projects,
    inbox: env.inbox,
    settings: env.settings,
    runner: { isConnected: () => false, providers: () => [] },
    artifacts: {} as OrchestrationDeps["artifacts"],
    github: {
      createIssue: async (project: { id: string }, issue: { title: string }) =>
        env.gh.openIssue({ projectId: project.id, title: issue.title, author: issueAuthor }),
    } as unknown as OrchestrationDeps["github"],
  });
  service.start();
  return service;
}

let decorate: InputDecorator;
let turns = 0;
let turn = "";
/** A message reaches a session and starts its turn, as `SessionService.sendNow` delivers one. */
function startTurn(id: string, input: UserInput, from: QueueSender) {
  const decorated = decorate(env.repo.get(id), input, from);
  turns += 1;
  turn = `u${turns}`;
  append(id, { type: "turn.started", threadId: "t", turnId: turn });
  message(id, decorated.input);
  decorated.delivered?.();
}
function message(id: string, input: UserInput) {
  const item = { id: `m${env.store.headSeq()}`, kind: "user_message", status: "completed", input };
  append(id, { type: "item.completed", threadId: "t", turnId: turn, item });
  return item.id;
}
const text = (words: string): UserInput => ({ text: words, attachments: [] });

const caller = (sessionId: string) =>
  ({
    services: { orchestration, projects: env.factory.ctx.projects } as unknown as AppServices,
    caller: "mcp",
    sessionId,
    projectId: env.project.id,
  }) as unknown as ServerToolContext<"project">;
/** The orchestrator passes something on to the PM, whose turn on it begins. */
const passOn = () =>
  messagePm.handler(
    { projectId: env.project.id, text: "Add a wish list and a gift note" },
    caller("orc") as unknown as ServerToolContext<"global">,
  );
/** The PM files an issue; `requested`: it says this is what the user asked for. */
const file = (title: string, requested = false) =>
  createIssue.handler({ title, body: "", requested }, caller("pm"));

/** What the Den says each work item was asked for with, once the factory took the issues in. */
async function askedFor() {
  await env.factory.tick(env.project.id);
  const { items } = new DenService({ db: env.db.db, factory: env.factory.ctx }).snapshot();
  return Object.fromEntries(items.map((i) => [i.title, i.askedFor]));
}

describe("the message work came from", () => {
  it("reaches every issue the PM files for it, also over a restart, and no other", async () => {
    startTurn("orc", text("I want a wish list and a gift note"), "user");
    const said = env.repo.threadPage("orc", "t", { limit: 10 }).items[0];
    await passOn();
    // The server restarts while the PM works: the runner keeps its turn going.
    orchestration.stop();
    orchestration = orchestrate();
    await file("Wish list", true);
    await file("Gift note", true);
    await file("A typo seen on the way");
    env.gh.openIssue({ projectId: env.project.id, title: "Filed by hand", author: "codeden" });

    const ref = { sessionId: "orc", itemId: said?.item.id, at: said?.createdAt };
    expect(await askedFor()).toEqual({
      "Wish list": ref,
      "Gift note": ref,
      "A typo seen on the way": null,
      "Filed by hand": null,
    });
  });

  it("is not known when nobody's message, or more than one, may be behind it", async () => {
    // CodeDen woke the orchestrator.
    startTurn("orc", text("Automatic wake-up"), "codeden");
    await passOn();
    await file("From a wake-up", true);
    append("pm", { type: "turn.completed", threadId: "t", turnId: turn });
    append("orc", { type: "turn.completed", threadId: "t", turnId: "u1" });

    // The user added a second message while the orchestrator worked on the first.
    startTurn("orc", text("Add a wish list"), "user");
    message("orc", text("And fix the footer"));
    await passOn();
    await file("From one of two", true);
    append("pm", { type: "turn.completed", threadId: "t", turnId: turn });

    // The user wrote to the PM, not to the orchestrator.
    startTurn("pm", text("Add a gift note"), "user");
    await file("Asked of the PM", true);

    expect(await askedFor()).toEqual({
      "From a wake-up": null,
      "From one of two": null,
      "Asked of the PM": null,
    });
  });

  it("lets nothing in: an issue by an author who isn't trusted is still ignored", async () => {
    startTurn("orc", text("Add a wish list"), "user");
    await passOn();
    issueAuthor = "stranger";
    const { number } = (await file("Wish list", true)) as { number: number };
    expect(env.db.db.select().from(factoryRequests).all()).toHaveLength(1);
    expect(await askedFor()).toEqual({});
    const item = env.factory.data.items(env.project.id).find((i) => i.issue?.number === number);
    expect(item).toMatchObject({ stage: "ignored", trust: "untrusted" });
  });
});
