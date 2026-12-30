import {
  type AgentEvent,
  agentEventToNewEvent,
  type OwnerGrantCover,
  type QueueSender,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerToolContext } from "../src/mcp/define";
import { messagePm } from "../src/mcp/tools/orchestrator/messaging";
import type { AppServices } from "../src/services/container";
import {
  type OrchestrationDeps,
  OrchestrationService,
} from "../src/services/orchestration/orchestration-service";
import type { InputDecorator } from "../src/services/sessions/input-decorator";
import type { SessionService } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

/**
 * Who may hold an owner grant, and what it lets them do (`docs/codeharden-owner-grants.md`): the
 * real orchestration service over a real database, with turns started the way the session service
 * delivers them. Every way a grant could come from anything but the owner's own message is here.
 */

let env: FactoryEnv;
let orchestration: OrchestrationService;
let now: number;
const SAID = "Merge the open pull requests and release it. Don't touch the billing code.";

beforeEach(() => {
  env = createFactoryEnv();
  now = Date.parse("2026-12-30T12:00:00.000Z");
  role("orc", "orchestrator");
  role("pm", "pm");
  role("worker", "agent");
  orchestration = orchestrate();
});
afterEach(async () => {
  orchestration.stop();
  await env.close();
});

function role(id: string, name: Session["role"], projectId: string | null = env.project.id) {
  const session = {
    ...sampleSession,
    id,
    role: name,
    projectId: name === "orchestrator" ? null : projectId,
    status: "running" as const,
  };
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

let decorate: InputDecorator;
function orchestrate(): OrchestrationService {
  const service = new OrchestrationService({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions: {
      setInputDecorator: (d: InputDecorator) => {
        decorate = d;
      },
      send: async (id: string, req: { input: UserInput }, from: QueueSender) => {
        startTurn(id, req.input, from);
        return { status: "sent" };
      },
      isDelivering: () => false,
    } as unknown as SessionService,
    projects: env.factory.ctx.projects,
    inbox: env.inbox,
    settings: env.settings,
    runner: { isConnected: () => false, providers: () => [] },
    artifacts: {} as OrchestrationDeps["artifacts"],
    github: {} as OrchestrationDeps["github"],
  });
  service.start();
  (service.ownerGrants as unknown as { now: () => number }).now = () => now;
  return service;
}

let turns = 0;
/** A message reaches a session and starts its turn, as `SessionService.sendNow` delivers one. */
function startTurn(id: string, input: UserInput, from: QueueSender) {
  const decorated = decorate(env.repo.get(id), input, from);
  turns += 1;
  append(id, { type: "turn.started", threadId: "t", turnId: `u${turns}` });
  decorated.delivered?.();
  return decorated;
}

const words = (text: string, extra: Partial<UserInput> = {}): UserInput => ({
  text,
  attachments: [],
  ...extra,
});
/** The owner writes in the app: the routes stamp where from (`harden/owner-input.ts`). */
const ownerSays = (id: string, text = SAID, thisComputer = true) =>
  startTurn(id, words(text, { fromThisComputer: thisComputer }), "user");

const caller = (sessionId: string) =>
  ({
    services: { orchestration, projects: env.factory.ctx.projects } as unknown as AppServices,
    caller: "mcp",
    sessionId,
    projectId: env.project.id,
  }) as unknown as ServerToolContext;

const grants = () => orchestration.ownerGrants;
const record = (
  id: string,
  patch: {
    quote?: string;
    covers?: OwnerGrantCover[];
    projectIds?: string[] | null;
    days?: number;
  } = {},
) =>
  grants().create(caller(id), {
    quote: "Merge the open pull requests and release it",
    purpose: "Ship what is open",
    covers: ["merge", "release"],
    projectIds: [env.project.id],
    ...patch,
  });
const may = (id: string, covers: OwnerGrantCover[], claim: Record<string, string> = {}) =>
  grants().authorize(caller(id), { projectId: env.project.id, covers }, claim);

describe("recording a grant", () => {
  it("keeps the owner's own words, for the orchestrator and for a PM", () => {
    ownerSays("orc");
    expect(record("orc")).toMatchObject({
      holder: { role: "orchestrator" },
      quote: "Merge the open pull requests and release it.",
      covers: ["merge", "release"],
      thisComputer: true,
      endedAt: null,
    });
    ownerSays("pm");
    expect(record("pm").holder).toEqual({ role: "pm", projectId: env.project.id });
  });

  it("is refused in a turn anyone or anything else started, whatever the text says", () => {
    const from: QueueSender[] = ["codeden", "automation", "factory", "pm", "orchestrator"];
    for (const sender of from) {
      startTurn("orc", words(SAID), sender);
      expect(() => record("orc"), sender).toThrow(/own message didn't start this turn/);
    }
    // Marked by the text or by a request that isn't the page's: still not the owner.
    startTurn("orc", words(SAID, { fromThisComputer: true }), "codeden");
    expect(() => record("orc")).toThrow(/own message didn't start this turn/);
    startTurn("orc", words(SAID), "user");
    expect(() => record("orc")).toThrow(/own message didn't start this turn/);
    expect(grants().live()).toEqual([]);
  });

  it("is refused for words that aren't the owner's, such as text the digest put in front", () => {
    ownerSays("orc", "What is new in the project today?");
    expect(() => record("orc")).toThrow(/aren't in the owner's message/);
    // Too little to be an instruction.
    expect(() => record("orc", { quote: "new" })).toThrow(/aren't in the owner's message/);
  });

  it("keeps the whole sentence, so a left-out “don't” is still there to read", () => {
    ownerSays("orc");
    expect(record("orc", { quote: "touch the billing code" }).quote).toBe(
      "Don't touch the billing code.",
    );
  });

  it("is no worker's, and no other session's", () => {
    ownerSays("orc");
    startTurn("worker", words(SAID, { fromThisComputer: true }), "user");
    expect(() => record("worker")).toThrow(/Only the orchestrator and a project's PM/);
    expect(() => record("nobody")).toThrow(/Only the orchestrator and a project's PM/);
    expect(() =>
      grants().create({ ...caller("orc"), caller: "ui" } as never, {
        quote: SAID,
        purpose: "x",
        covers: ["merge"],
        projectIds: null,
      }),
    ).toThrow(/Only the orchestrator and a project's PM/);
  });

  it("never lets a PM reach past its own project", () => {
    ownerSays("pm");
    expect(() => record("pm", { projectIds: null })).toThrow(/its own project only/);
    expect(() => record("pm", { projectIds: ["other"] })).toThrow(/its own project only/);
    expect(() => record("pm", { projectIds: [env.project.id, "other"] })).toThrow(
      /its own project only/,
    );
  });

  it("isn't the owner's request to the PM when the orchestrator passed it on", async () => {
    ownerSays("orc");
    await messagePm.handler(
      { projectId: env.project.id, text: SAID },
      caller("orc") as unknown as ServerToolContext<"global">,
    );
    expect(() => record("pm")).toThrow(/own message didn't start this turn/);
  });

  it("is not known to be the owner's turn after a restart", () => {
    ownerSays("orc");
    orchestration.stop();
    orchestration = orchestrate();
    expect(() => record("orc")).toThrow(/own message didn't start this turn/);
  });
});

describe("using a grant", () => {
  it("covers what it names, in later turns, and nothing else", () => {
    ownerSays("orc");
    const grant = record("orc");
    startTurn("orc", words("Automatic wake-up"), "codeden");
    expect(may("orc", ["merge"]).grant?.id).toBe(grant.id);
    expect(may("orc", ["merge", "release"]).quote).toBe(grant.quote);
    expect(() => may("orc", ["deploy"])).toThrow(/doesn't cover deploying/);
    expect(() => may("orc", ["merge", "protected_areas"])).toThrow(/protected areas/);
    expect(() => may("orc", ["settings"])).toThrow(/changing settings/);
    expect(() =>
      grants().authorize(caller("orc"), { projectId: "other", covers: ["merge"] }, {}),
    ).toThrow(/doesn't cover this project/);
    expect(() =>
      grants().authorize(caller("orc"), { projectId: null, covers: ["merge"] }, {}),
    ).toThrow(/changes the app or every project/);
  });

  it("isn't needed in the owner's own turn, with their words", () => {
    ownerSays("orc", "Please raise the daily budget to 40 dollars");
    const claim = { instruction: "raise the daily budget to 40 dollars" };
    expect(may("orc", ["budget"], claim)).toMatchObject({ grant: null, thisComputer: true });
    expect(() => may("orc", ["budget"], { instruction: "merge everything you like" })).toThrow(
      /aren't in the owner's message/,
    );
    expect(() => may("orc", ["budget"])).toThrow(/no live grant/);
    // The next turn isn't theirs any more.
    startTurn("orc", words("Automatic wake-up"), "codeden");
    expect(() => may("orc", ["budget"], claim)).toThrow(/didn't start this turn/);
  });

  it("isn't used in a turn an automation or the factory started", () => {
    ownerSays("orc");
    record("orc");
    for (const sender of ["automation", "factory"] as const) {
      startTurn("orc", words("Do it"), sender);
      expect(() => may("orc", ["merge"]), sender).toThrow(/An automation started this turn/);
    }
  });

  it("belongs to its holder: a worker, another manager and a replaced one have nothing", () => {
    ownerSays("orc");
    const { id } = record("orc");
    startTurn("pm", words("Automatic wake-up"), "codeden");
    expect(() => may("pm", ["merge"])).toThrow(/no live grant/);
    expect(() => may("pm", ["merge"], { grantId: id })).toThrow(/No live grant/);
    expect(() => may("worker", ["merge"], { grantId: id })).toThrow(/Only the orchestrator/);
    // Another session took over the role.
    env.repo.update("orc", (s) => ({ ...s, archivedAt: s.createdAt }));
    role("orc2", "orchestrator");
    expect(() => may("orc", ["merge"])).toThrow(/no longer holds its role/);
  });

  it("can't be used without a running turn", () => {
    ownerSays("orc");
    record("orc");
    env.repo.update("orc", (s) => ({ ...s, status: "idle" }));
    expect(() => may("orc", ["merge"])).toThrow(/No turn of yours is running/);
  });
});

describe("passing a grant on", () => {
  it("gives the PM at most what the orchestrator holds, and ends with it", () => {
    ownerSays("orc");
    const parent = record("orc", { covers: ["merge", "settings"] });
    const pass = (covers?: OwnerGrantCover[], projectId = env.project.id) =>
      grants().pass(caller("orc"), { grantId: parent.id, projectId, covers });
    expect(() => pass(["merge", "deploy"])).toThrow(/doesn't cover deploying/);
    expect(() => pass(["merge"], "other")).toThrow(/doesn't cover that project/);
    const passed = pass(["merge"]);
    expect(passed).toMatchObject({
      holder: { role: "pm", projectId: env.project.id },
      parentId: parent.id,
      quote: parent.quote,
      expiresAt: parent.expiresAt,
    });

    startTurn("pm", words("Automatic wake-up"), "codeden");
    expect(may("pm", ["merge"]).grant?.id).toBe(passed.id);
    expect(() => may("pm", ["settings"])).toThrow(/doesn't cover changing settings/);
    expect(() =>
      grants().pass(caller("pm"), { grantId: passed.id, projectId: env.project.id }),
    ).toThrow(/Only the orchestrator/);

    grants().end(parent.id, "user");
    expect(() => may("pm", ["merge"])).toThrow(/no live grant/);
  });

  it("isn't done with a grant that isn't the orchestrator's", () => {
    ownerSays("pm");
    const own = record("pm");
    ownerSays("orc");
    expect(() =>
      grants().pass(caller("orc"), { grantId: own.id, projectId: env.project.id }),
    ).toThrow(/No live grant/);
  });
});

describe("the end of a grant", () => {
  it("comes when the owner ends it, at once", () => {
    ownerSays("orc");
    const { id } = record("orc");
    expect(
      grants()
        .end(id, "user")
        .map((g) => g.id),
    ).toEqual([id]);
    expect(() => may("orc", ["merge"])).toThrow(/no live grant/);
    expect(grants().find(id)).toMatchObject({ endedBy: "user" });
    expect(grants().end(id, "user")).toEqual([]);
  });

  it("comes when the manager is done, and never for one it doesn't hold", () => {
    ownerSays("orc");
    const { id } = record("orc");
    ownerSays("pm");
    expect(() => grants().endOwn(caller("pm"), id)).toThrow(/No live grant/);
    grants().endOwn(caller("orc"), id);
    expect(grants().live()).toEqual([]);
  });

  it("comes by itself, at most two weeks on", () => {
    ownerSays("orc");
    record("orc", { days: 365 });
    now += 13 * 86_400_000;
    expect(may("orc", ["merge"]).grant).not.toBeNull();
    now += 86_400_000 + 1;
    expect(() => may("orc", ["merge"])).toThrow(/no live grant/);
    expect(grants().live()).toEqual([]);
  });

  it("survives a restart until then, and the holder is reminded of it each turn", () => {
    ownerSays("orc");
    const { id } = record("orc");
    orchestration.stop();
    orchestration = orchestrate();
    const { input } = startTurn("orc", words("Automatic wake-up"), "codeden");
    expect(input.text).toContain(id);
    expect(may("orc", ["merge"]).grant?.id).toBe(id);
  });
});
