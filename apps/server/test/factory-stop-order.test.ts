/**
 * Stopping and starting a factory (§10.1), whoever says it and whatever it arrives in: the last
 * word wins, and the Den never undoes a stop that was made anywhere else.
 */
import type { Project, Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DenService } from "../src/services/den/den-service";
import { DenSwitches } from "../src/services/den/switches";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
beforeEach(async () => {
  env = createFactoryEnv();
  await enable("software_factory");
  const names = { id: OTHER, name: "other", slug: "other" };
  const project = { ...env.project, ...names, autonomyMode: "software_factory" } as Project;
  env.store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
});
afterEach(() => env.close());
const { enable, verifying, backlogItem, item, tick } = factorySteps(() => env);

const id = () => env.project.id;
/** A second factory, without work and without a tick under way. */
const OTHER = "p-other";
const loop = (project = id()) => env.factory.data.loopOrNew(project);
const isStopped = (project = id()) => env.factory.ctx.projects.get(project).killSwitch;
const isGlobal = () => env.settings.get().factory.killSwitch;
const den = () => new DenSwitches(env.factory);
const words = {
  "Den: finish, then stop": () => den().stop("drain"),
  "Den: stop now": () => den().stop("now"),
  "Den: go": () => den().resume(),
  "app: finish, then stop": () => env.factory.setKillSwitch(id(), true, { mode: "drain" }),
  "app: stop now": () => env.factory.setKillSwitch(id(), true),
  "app: release": () => env.factory.setKillSwitch(id(), false),
  "app: resume": () => env.factory.resume(id()),
  "global: stop now": () => env.factory.setGlobalKillSwitch(true),
  "global: release": () => env.factory.setGlobalKillSwitch(false),
  "other: stop now": () => env.factory.setKillSwitch(OTHER, true),
};
type Word = keyof typeof words;
const all = Object.keys(words) as Word[];
/** The stops to begin with; after the others there is nothing left to happen by itself. */
const FIRST: Word[] = [
  "Den: finish, then stop",
  "Den: stop now",
  "app: finish, then stop",
  "global: stop now",
];
/** A stop, and any two words after it: while it waits, while it is carried out, or once it holds. */
const after = (among: Word[]) =>
  among
    .filter((word) => FIRST.includes(word))
    .flatMap((a) => among.flatMap((b) => among.map((c): Word[] => [a, b, c])));
/** One project by itself, and then everything that reaches further than that. */
const near = after(all.filter((word) => /^(Den|app)/.test(word)));
const far = after(all.filter((word) => !/^app: (stop now|re)/.test(word))).filter((said) =>
  said.some((word) => !word.startsWith("Den")),
);

/** Lets everything that can go on do so. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** An issue nobody let in: every tick that takes on work asks GitHub who the user is for it. */
const untrustedIssue = () =>
  env.factory.data.createItem({
    projectId: id(),
    workKey: "issue:99",
    title: "From a stranger",
    summary: "",
    source: "issue",
    stage: "ignored",
    issue: { number: 99, url: "https://github.com/acme/app/issues/99" },
  });

/** Keeps the next tick under way until `end` is called; what comes meanwhile waits behind it. */
async function holdTick(): Promise<() => Promise<unknown>> {
  let end = () => {};
  const held = new Promise<void>((resolve) => {
    end = resolve;
  });
  const login = vi.spyOn(env.gh, "viewerLogin").mockImplementationOnce(async () => {
    await held;
    return "codeden";
  });
  const tick = env.factory.tick(id());
  for (let n = 0; n < 200 && login.mock.calls.length === 0; n++) await settle();
  expect(login).toHaveBeenCalled();
  return () => {
    end();
    login.mockRestore();
    return tick;
  };
}

type Stop = "drain" | "now" | null;
interface State {
  stop: Stop;
  isDens: boolean;
}

/** What should come of the words, told in the order they were said. */
function meant(said: readonly Word[], { work, waits }: { work: boolean; waits: boolean }) {
  const mine: State = { stop: null, isDens: false };
  const other: State = { stop: null, isDens: false };
  let global = false;
  // With nothing in flight a drain is over as soon as it begins.
  const drain = (p: State) => (p === mine && (work || waits) ? "drain" : "now");
  const stop = (p: State, how: Stop, isDens: boolean) => {
    if (!isDens) p.isDens = false;
    else if (!p.stop) p.isDens = true;
    p.stop = p.stop === "now" ? "now" : how;
  };
  for (const word of said) {
    for (const p of [mine, other]) {
      if (word === "Den: stop now") stop(p, "now", true);
      if (word === "Den: finish, then stop" && !global) stop(p, drain(p), true);
      if (word === "Den: go" && p.isDens) p.stop = null;
      if (word === "global: stop now") {
        if (p.stop) p.stop = "now";
        p.isDens = false;
      }
    }
    if (word === "app: finish, then stop" && !global) stop(mine, drain(mine), false);
    if (word === "app: stop now") stop(mine, "now", false);
    if (word === "other: stop now") stop(other, "now", false);
    if (word === "app: release") mine.stop = null;
    if (word === "app: resume" && mine.stop === "drain") mine.stop = null;
    if (word.startsWith("global")) global = word === "global: stop now";
    for (const p of [mine, other]) if (!p.stop) p.isDens = false;
  }
  if (mine.stop === "drain" && !work) mine.stop = "now";
  return { mine, other, global };
}

function actual() {
  const of = (project: string): State => {
    const { drain, stoppedInDen } = loop(project);
    const stop = isStopped(project) ? "now" : drain ? "drain" : null;
    return { stop, isDens: stop !== null && stoppedInDen !== null };
  };
  return { mine: of(id()), other: of(OTHER), global: isGlobal() };
}

/** Resolves `gate` when `open` is called. */
function gate() {
  let open = () => {};
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { closed, open: () => open() };
}

describe("the last word", () => {
  const cases = [
    { work: true, waits: true, said: "near", all: near },
    { work: true, waits: false, said: "near", all: near },
    { work: false, waits: true, said: "near", all: near },
    { work: true, waits: true, said: "far", all: far },
    { work: true, waits: false, said: "far", all: far },
  ];
  it.each(cases)("wins ($said, work in flight: $work, behind a tick: $waits)", async (at) => {
    // Its pull request waits for CI, and keeps its place when everything is stopped.
    if (at.work) await verifying("pending");
    untrustedIssue();
    const wrong: string[] = [];
    for (const said of at.all) {
      const end = at.waits ? await holdTick() : null;
      const answers = [];
      for (const word of said) {
        // A drain is refused while everything is stopped already.
        answers.push(Promise.resolve(words[word]()).catch(() => {}));
        await settle();
        await settle();
      }
      await end?.();
      await Promise.all(answers);
      await settle();
      const [is, should] = [actual(), meant(said, at)].map((state) => JSON.stringify(state));
      if (is !== should) wrong.push(`${said.join(" > ")}: ${is}, not ${should}`);
      await words["global: release"]();
      await words["app: release"]();
      await words["app: resume"]();
      await env.factory.setKillSwitch(OTHER, false);
    }
    expect(wrong).toEqual([]);
  });
});

describe("what is under way when a word arrives", () => {
  it("stops the agents a tick is starting, and lets it start no more", async () => {
    const [first, second] = [backlogItem("First", 3), backlogItem("Second", 4)];
    const { closed, open } = gate();
    const { start } = env.sessions;
    env.sessions.start = async (...args) => {
      await closed;
      return start(...args);
    };
    const tick = env.factory.tick(id());
    await settle();
    expect(await den().stop("now")).toMatchObject({ halted: 0 });
    open();
    await tick;
    for (let n = 0; n < 5; n++) await settle();
    expect(env.starts).toHaveLength(1);
    expect(env.repo.list({ projectId: id() }).map((s) => s.status)).toEqual(["stopped"]);
    expect([item(first.id).stage, item(second.id).stage]).toEqual(["backlog", "backlog"]);
  });

  it("goes on although the work of a drain finished in the tick that go arrived in", async () => {
    const work = await verifying("pending");
    await den().stop("drain");
    const { closed, open } = gate();
    const read = vi.spyOn(env.gh, "prDetails").mockImplementationOnce(async (_project, number) => {
      await closed;
      return env.gh.prs.get(number) as never;
    });
    const tick = env.factory.tick(id());
    for (let n = 0; n < 200 && read.mock.calls.length === 0; n++) await settle();
    expect(read).toHaveBeenCalled();
    const go = den().resume();
    await settle();
    env.factory.data.updateItem(work.id, (i) => ({ ...i, stage: "rejected" }));
    open();
    await Promise.all([tick, go]);
    expect(actual().mine).toEqual({ stop: null, isDens: false });
    // Nor does anybody hear that it stopped.
    expect(env.inbox.list().filter((i) => i.title.startsWith("Factory stopped"))).toEqual([]);
  });

  it("starts again only once a stop has been carried out, and not at all after another", async () => {
    await verifying("pending");
    const { closed, open } = gate();
    const { stop } = env.sessions;
    const [builder] = env.repo.list({ projectId: id() });
    if (builder) env.repo.update(builder.id, (s) => ({ ...s, status: "running" }));
    env.sessions.stop = async (...args) => {
      await closed;
      return stop(...args);
    };
    const first = words["app: stop now"]();
    await settle();
    const go = words["app: release"]();
    await settle();
    expect(isStopped()).toBe(true);
    const last = words["Den: stop now"]();
    open();
    await Promise.all([first, go, last]);
    // The person had started it again, so the stop that holds is the Den's.
    expect(actual().mine).toEqual({ stop: "now", isDens: true });
    await words["Den: go"]();
    expect(actual().mine.stop).toBeNull();
  });

  it("leaves a pause to whoever looks at its reason", async () => {
    const reason = "3 failures in a row";
    env.factory.data.saveLoop({ ...loop(), state: "paused", pausedReason: reason });
    await den().stop("now");
    await env.factory.tick(id());
    expect(await den().resume()).toMatchObject({ running: ["other"], paused: [{ reason }] });
    await env.factory.tick(id());
    expect(loop()).toMatchObject({ state: "paused", pausedReason: reason });
    await env.factory.resume(id());
    await env.factory.tick(id());
    expect(loop()).toMatchObject({ state: "idle", pausedReason: null });
    // A reason that is over doesn't come back with the next stop.
    env.factory.data.saveLoop({ ...loop(), pausedReason: reason });
    await den().stop("now");
    await den().resume();
    expect(loop().state).toBe("idle");
  });
});

describe("a stop is true", () => {
  const snapshot = () => new DenService({ db: env.db.db, factory: env.factory.ctx }).snapshot();
  /**
   * Two agents at work, the first of which can't be stopped until `give`. Its session ends all the
   * same, as when something the agent started goes on: nothing but the runner's answer tells.
   */
  async function stubborn() {
    const [first, second] = [backlogItem("First", 3), backlogItem("Second", 4)];
    await tick();
    const agent = item(first.id).builderSessionId ?? "";
    const tries: { force?: boolean }[] = [];
    const { stop } = env.sessions;
    let isStubborn = true;
    env.sessions.stop = async (sessionId, opts = {}) => {
      if (sessionId === agent) {
        tries.push(opts);
        env.repo.update(agent, (s) => ({ ...s, status: "stopped" }));
        if (isStubborn) throw new Error("The agent still runs");
      }
      return stop(sessionId, opts);
    };
    const give = () => {
      isStubborn = false;
    };
    return { first, second, agent, tries, give };
  }

  it("or it says which agent still runs, keeps its work with it, and keeps trying", async () => {
    const { first, second, agent, tries, give } = await stubborn();
    const started = env.starts.length;
    const res = await den().stop("now");
    expect(res).toMatchObject({ halted: 1, stillRunning: [{ id: id(), sessions: [agent] }] });
    expect(tries.map((t) => t.force === true)).toEqual([false, true]);
    expect(snapshot()).toMatchObject({ stopped: false });
    expect((await env.factory.status(id())).stillRunning).toEqual([agent]);
    expect(item(first.id)).toMatchObject({ stage: "building", builderSessionId: agent });
    expect(item(second.id)).toMatchObject({ stage: "backlog", builderSessionId: null });
    const told = () => env.inbox.find(`inbox:factory-running:${id()}`);
    expect(told()).toMatchObject({ status: "open", sessionId: agent });

    // Stopping once more forgets it no more than a restart, where only what was written down is left.
    expect((await den().stop("now")).stillRunning).toMatchObject([{ sessions: [agent] }]);
    expect(item(first.id)).toMatchObject({ stage: "building", builderSessionId: agent });
    env.restart();
    await env.factory.tick(id());
    expect(tries.at(-1)?.force).toBe(true);
    expect(snapshot().stopped).toBe(false);
    give();
    await env.factory.tick(id());
    expect(snapshot().stopped).toBe(true);
    expect(item(first.id)).toMatchObject({ stage: "backlog", builderSessionId: null });
    expect(told()).toMatchObject({ status: "resolved" });
    expect(env.starts).toHaveLength(started);
  });

  it("and nobody else starts on its work before it is gone, also once the factory runs again", async () => {
    const { first, agent, give } = await stubborn();
    await den().stop("now");
    await den().resume();
    const builders = () => env.starts.filter((s) => s.workKey === first.workKey);
    for (let n = 0; n < 2; n++) await env.factory.tick(id());
    expect(builders()).toHaveLength(1);
    expect(item(first.id)).toMatchObject({ stage: "building", builderSessionId: agent });
    expect(env.inbox.find(`inbox:factory-running:${id()}`)?.status).toBe("open");
    give();
    await env.factory.tick(id());
    expect(builders()).toHaveLength(2);
    expect(item(first.id).builderSessionId).not.toBe(agent);
    expect(env.inbox.find(`inbox:factory-running:${id()}`)?.status).toBe("resolved");
  });

  it("for every agent there is, all told at the same moment, in every project", async () => {
    const [work] = [backlogItem()];
    await tick();
    const agents = [item(work.id).builderSessionId ?? ""];
    const like = env.repo.get(agents[0] ?? "");
    const add = (id: string, projectId: string, status: Session["status"]) => {
      const createdAt = new Date(Date.parse(like.createdAt) + 60_000).toISOString();
      const session = { ...like, id, projectId, status, createdAt, workKey: `issue:${id}` };
      env.repo.create(session, {
        ...{ workspaceMode: "repo_root", workspaceFallback: null, forced: null, queuedBehind: [] },
      } as Parameters<typeof env.repo.create>[1]);
      return id;
    };
    // Older than the thousand sessions a list ends at.
    for (let n = 0; n < 1_001; n++) add(`done-${n}`, id(), "completed");
    agents.push(add("elsewhere", OTHER, "idle"));
    const asked: string[] = [];
    const { closed, open } = gate();
    const { stop } = env.sessions;
    env.sessions.stop = async (...args) => {
      asked.push(args[0]);
      await closed;
      return stop(...args);
    };
    const stopping = words["global: stop now"]();
    await settle();
    expect([...new Set(asked)].sort()).toEqual(agents.sort());
    expect(loop().stillRunning).toEqual([item(work.id).builderSessionId]);
    open();
    expect(await stopping).toMatchObject({ stillRunning: [] });
    expect(loop().stillRunning).toEqual([]);
  });

  it("before the agents are gone, also when CodeDen is closed in the middle of it", async () => {
    const work = backlogItem();
    await tick();
    const { stop } = env.sessions;
    env.sessions.stop = () => new Promise(() => {});
    void den().stop("now");
    await settle();
    expect(snapshot().stopped).toBe(false);
    env.sessions.stop = stop;
    env.restart();
    await env.factory.tick(id());
    expect(snapshot().stopped).toBe(true);
    expect(item(work.id)).toMatchObject({ stage: "backlog", builderSessionId: null });
  });

  it("when a drain that waited for a tick is all that was said before a restart", async () => {
    await verifying("pending");
    untrustedIssue();
    const end = await holdTick();
    const asked = den().stop("drain");
    await settle();
    expect(snapshot().draining).toBe(true);
    const before = env.factory;
    env.restart();
    await env.factory.tick(id());
    expect(actual().mine).toEqual({ stop: "drain", isDens: true });
    // The process that was closed: only so that nothing of it outlives the test.
    before.stop();
    await end();
    await asked;
  });
});
