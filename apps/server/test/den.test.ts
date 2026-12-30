import {
  type AgentEvent,
  agentEventToNewEvent,
  DenSnapshot,
  FACTORY_HOLD_LABEL,
  type FactoryItem,
  type Project,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DenService } from "../src/services/den/den-service";
import { DenSwitches } from "../src/services/den/switches";
import { FACTORY_STARTER } from "../src/services/factory/sessions";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/** `GET /api/den`'s answer over a real database: several projects, and work from two days. */

let env: FactoryEnv;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(async () => {
  await env?.close();
  vi.useRealTimers();
});
const { enable } = factorySteps(() => env);

/** The clock, on the 14th (yesterday) or the 15th (today), local time. */
const clock = (day: 14 | 15, hour: number, minute = 0) => {
  const at = new Date(2026, 0, day, hour, minute);
  vi.setSystemTime(at);
  return at.toISOString();
};
const snapshot = () => new DenService({ db: env.db.db, factory: env.factory.ctx }).snapshot();

function addProject(id: string, patch: Partial<Project>) {
  const project = { ...env.project, id, name: id, slug: id, ...patch } as Project;
  env.store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
}

let issues = 0;
/** A docs change waiting for an agent. */
function queued(title: string, projectId = env.project.id): FactoryItem {
  issues += 1;
  const url = `https://github.com/acme/app/issues/${issues}`;
  return env.factory.data.createItem({
    projectId,
    workKey: `issue:${issues}`,
    title,
    summary: title,
    source: "issue",
    stage: "backlog",
    type: "docs",
    issue: { number: issues, url, title },
  });
}
const change = (item: FactoryItem, patch: Partial<FactoryItem>) =>
  env.factory.data.updateItem(item.id, (i) => ({ ...i, ...patch }));
const now = () => new Date().toISOString();
const merge = (item: FactoryItem) =>
  change(item, { stage: "merged", mergedAt: now(), finishedAt: now() });
const openPr = (number: number) => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state: "open" as const,
});

/** A builder of the item, in a turn that ends when the returned function is called. */
async function builder(item: FactoryItem) {
  const res = await env.sessions.start({
    projectId: item.projectId,
    startedBy: FACTORY_STARTER,
    workKey: item.workKey,
  } as unknown as Parameters<FactoryEnv["sessions"]["start"]>[0]);
  if (res.status !== "started") throw new Error("not started");
  const id = res.sessionId;
  const append = (...events: unknown[]) =>
    env.store.append((events as AgentEvent[]).map((e) => agentEventToNewEvent(id, e)));
  append(
    { type: "thread.started", thread: { id: "t" } },
    { type: "turn.started", threadId: "t", turnId: "u" },
  );
  return { id, end: () => append({ type: "turn.completed", threadId: "t", turnId: "u" }) };
}

it("answers with today's work of every factory project, and nothing that is over since yesterday", async () => {
  clock(14, 22);
  env = createFactoryEnv();
  await enable("dark_factory");
  addProject("p-site", { autonomyMode: "software_factory", killSwitch: true });
  addProject("p-plain", { autonomyMode: "assisted" });
  addProject("p-gone", { autonomyMode: "dark_factory", archivedAt: now() });
  merge(queued("Merged last night"));
  // Stopped with its pull request still open: it waits for a person until they decide.
  change(queued("Stopped last night"), {
    stage: "failed",
    failureKind: "checks",
    attempts: 3,
    pr: openPr(41),
    finishedAt: now(),
  });
  queued("Not this project's mode", "p-plain");

  clock(14, 23, 30);
  const overnight = queued("Built overnight");
  const agent = await builder(overnight);
  change(overnight, { stage: "building", builderSessionId: agent.id });
  const reviewed = clock(15, 0, 30);
  change(overnight, { stage: "verifying", pr: openPr(42) });
  // The builder's turn runs on for a minute: no work on the review it handed the item to.
  clock(15, 0, 31);
  agent.end();

  const asked = clock(15, 8);
  const question = queued("Asks a question");
  const asking = await builder(question);
  change(question, { stage: "building", builderSessionId: asking.id });
  env.repo.update(asking.id, (s) => ({ ...s, status: "waiting" }));
  merge(queued("Merged this morning", "p-site"));
  const parked = queued("Held out of the loop");
  env.store.append([
    {
      type: "issue.opened",
      sessionId: null,
      payload: {
        issue: {
          ...env.gh.openIssue({ projectId: env.project.id, title: "Held", author: "codeden" }),
          number: parked.issue?.number as number,
          labels: [FACTORY_HOLD_LABEL],
        },
      },
    },
  ]);

  clock(15, 9);
  env.spend = { usd: 4.2, tokens: 1200 };
  const den = snapshot();
  expect(DenSnapshot.parse(JSON.parse(JSON.stringify(den)))).toEqual(den);
  expect(den).toMatchObject({ stopped: false, draining: false, mergedToday: 1 });
  const midnight = new Date(2026, 0, 15).toISOString();
  expect(den.dayStart).toBe(midnight);
  expect(den.projects.map((p) => [p.id, p.loopState, p.spendToday.usd, p.dailyBudget.usd])).toEqual(
    expect.arrayContaining([
      ["p-app", "idle", 4.2, 10],
      ["p-site", "stopped", 4.2, 10],
    ]),
  );
  expect(den.projects).toHaveLength(2);

  const items = new Map(den.items.map((i) => [i.title, i]));
  expect([...items.keys()].sort()).toEqual([
    "Asks a question",
    "Built overnight",
    "Merged this morning",
    "Stopped last night",
  ]);
  expect(items.get("Stopped last night")?.need).toEqual({
    kind: "retry",
    label: "Retry: stopped after 3 revise rounds",
  });
  expect(items.get("Asks a question")).toMatchObject({
    need: { kind: "answer" },
    activeSessionId: asking.id,
    working: false,
    askedFor: null,
    trail: [{ step: "implement", from: asked, to: null, worked: true }],
  });
  // Clipped to today, and only the stay an agent worked in says so.
  expect(items.get("Built overnight")).toMatchObject({
    need: null,
    activeSessionId: null,
    trail: [
      { step: "implement", from: midnight, to: reviewed, worked: true },
      { step: "review", from: reviewed, to: null, worked: false },
    ],
  });
  expect(items.get("Merged this morning")).toMatchObject({ step: "done", trail: [] });
  // The same figures as the Factory view.
  const status = await env.factory.status(env.project.id);
  expect(status.spendToday).toEqual(den.projects.find((p) => p.id === "p-app")?.spendToday);

  env.updateProject({ killSwitch: true });
  expect(snapshot().stopped).toBe(true);
});

it("keeps asking for an answer after the turn the question was asked in", async () => {
  clock(15, 9);
  env = createFactoryEnv();
  await enable("software_factory");
  const item = queued("Asks, then ends its turn");
  const agent = await builder(item);
  change(item, { stage: "building", builderSessionId: agent.id });
  const ask = (type: "item.started" | "item.completed", status: "in_progress" | "completed") =>
    env.store.append([
      agentEventToNewEvent(agent.id, {
        type,
        threadId: "t",
        turnId: "u",
        item: {
          id: "ask-1",
          kind: "user_question",
          status,
          requestId: "r-1",
          deferred: true,
          questions: [
            { id: "q1", question: "Which?", options: [], multiSelect: false, allowFreeText: true },
          ],
        },
      }),
    ]);
  ask("item.started", "in_progress");
  agent.end();
  env.repo.update(agent.id, (s) => ({ ...s, status: "idle" }));
  const shown = () => snapshot().items[0];
  expect(shown()).toMatchObject({
    need: { kind: "answer" },
    activeSessionId: agent.id,
    working: false,
  });
  ask("item.completed", "completed");
  expect(shown()).toMatchObject({ need: null, activeSessionId: null });
});

describe("stopping and starting from the Den", () => {
  const stopped = () =>
    snapshot()
      .projects.filter((p) => p.killSwitch)
      .map((p) => p.id)
      .sort();
  // A new one each time, as on another device or after a restart: only the database remembers.
  const den = () => new DenSwitches(env.factory);

  /** Two factories that run, and one that was stopped in the full app for its own reason. */
  async function threeFactories() {
    clock(15, 9);
    env = createFactoryEnv();
    await enable("dark_factory");
    addProject("p-site", { autonomyMode: "software_factory" });
    addProject("p-own", { autonomyMode: "software_factory" });
    await env.factory.setKillSwitch("p-own", true);
    return env.project.id;
  }

  it("starts exactly what it stopped, also after a stop that took two tries", async () => {
    const main = await threeFactories();
    vi.spyOn(env.factory.ctx.sessions, "stopAll").mockRejectedValueOnce(new Error("no runner"));
    const first = await den().stop("now");
    expect(first.failed).toHaveLength(1);
    expect((await den().stop("now")).failed).toEqual([]);
    expect(stopped()).toEqual([main, "p-own", "p-site"].sort());
    expect(await den().resume()).toMatchObject({ stayed: [{ id: "p-own" }], failed: [] });
    expect(stopped()).toEqual(["p-own"]);

    // Started again and then stopped in the full app: from then on that is its own reason too.
    await den().stop("now");
    await env.factory.setKillSwitch("p-site", false);
    await env.factory.setKillSwitch("p-site", true);
    await den().resume();
    expect(stopped()).toEqual(["p-own", "p-site"]);
  });

  it("keeps whose stop it was when a tick was under way", async () => {
    const main = await threeFactories();
    const before = env.factory.data.loopOrNew(main);
    await den().stop("now");
    env.factory.data.saveLoop({ ...before, lastDigestDay: "2026-01-14" });
    await den().resume();
    expect(stopped()).toEqual(["p-own"]);
  });

  it("never releases a stop that was made anywhere else, the global switch included", async () => {
    const main = await threeFactories();
    await den().stop("drain");
    await env.factory.setKillSwitch("p-site", true);
    expect((await den().resume()).stayed.map((p) => p.id)).toEqual(["p-own", "p-site"]);
    expect(stopped()).toEqual(["p-own", "p-site"]);

    await den().stop("now");
    await env.factory.setGlobalKillSwitch(true);
    expect((await den().resume()).stayed).toHaveLength(3);
    expect(env.settings.get().factory.killSwitch).toBe(true);
    expect(stopped()).toEqual([main, "p-own", "p-site"].sort());
  });

  it("tells a drain that ended by itself from one that was cut short", async () => {
    const main = await threeFactories();
    const drained = () => snapshot().projects.find((p) => p.id === main)?.drained;
    const work = queued("In flight");
    change(work, { stage: "verifying", pr: openPr(43) });
    expect(await den().stop("drain")).toMatchObject({ draining: true, inFlight: 1 });
    await den().stop("now");
    expect([stopped().includes(main), drained()]).toEqual([true, false]);
    await den().resume();

    await den().stop("drain");
    merge(work);
    await env.factory.tick(main);
    expect([stopped().includes(main), drained()]).toEqual([true, true]);
  });
});
