/**
 * Stopping and starting a factory (§10.1), whoever says it and whatever it arrives in: the last
 * word wins, and the Den never undoes a stop that was made anywhere else.
 */
import type { Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
/** Lets everything that can go on do so. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

type Stop = "drain" | "now" | null;
interface State {
  stop: Stop;
  isDens: boolean;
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
});
