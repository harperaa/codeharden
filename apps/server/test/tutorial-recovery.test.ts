import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kinds, TutorialEnv } from "./support/tutorial-env";

/**
 * The factory tutorial (§13) when things don't go to plan: there is always a way on, out and to
 * start over, an abandoned one runs nothing, the person's stop of the app lasts, and a server
 * that stops in the middle of a look stops cleanly.
 */
let env: TutorialEnv;

beforeEach(async () => {
  env = await TutorialEnv.start();
});
afterEach(async () => {
  vi.useRealTimers();
  await env.end();
});

describe("a way on, out and to start over", () => {
  it("offers a folder no project ever had, though the last one's is gone", async () => {
    await env.untilAsk();
    const first = env.now().projectId ?? "";
    // The end is the person's choice; here only what stays listed matters.
    await env.say({ do: "start_over" });
    rmSync(env.folder(), { recursive: true });
    await env.say({ do: "decline" });
    expect((await env.open()).offer).toMatchObject({
      folder: env.folder("little-list-2"),
      name: "Little list 2",
    });
    // Nor one that was removed: adding its folder again would bring back its mode and GitHub.
    env.server.services.projects.archive(first);
    await env.say({ do: "decline" });
    expect((await env.open()).offer.folder).toBe(env.folder("little-list-2"));
    expect(await env.say({ do: "agree" })).toMatchObject({ step: "vision", problem: null });
    expect(env.now().projectId).not.toBe(first);
  });

  it("asks about the repository the app was connected to meanwhile, and works there", async () => {
    const { proposal } = await env.untilRepository();
    if (!proposal) throw new Error("no proposal");
    env.git(env.folder(), "remote", "add", "origin", "https://github.com/octo/elsewhere.git");
    env.git(env.home, "init", "--quiet", "--bare", env.bare("octo/elsewhere"));
    env.git(env.folder(), "push", "--quiet", env.bare("octo/elsewhere"), "HEAD:refs/heads/main");
    const asked = await env.say({ do: "create_repository", proposal });
    const there = { repository: "octo/elsewhere", url: "https://github.com/octo/elsewhere" };
    expect(asked).toMatchObject({
      step: "repository",
      connected: there,
      proposal: null,
      problem: null,
    });
    expect(env.repositories.size).toBe(0);
    // Only a yes to that one switches anything on.
    await env.say({ do: "use_repository", repository: "octo/another" });
    expect(env.now().step).toBe("repository");
    const made = await env.say({ do: "use_repository", repository: there.repository });
    expect(made.step).toBe("switch_on");
    expect(kinds(made).slice(-2)).toEqual(["repository_connected", "factory_on"]);
  });

  it("starts over from anywhere, with what was made left there and stopped", async () => {
    // Someone else's folder appeared between the offer and the yes, in the middle of making it.
    env.signedIn = false;
    await env.open();
    await env.say({ do: "agree" });
    env.signedIn = true;
    env.git(env.home, "init", "--quiet", env.folder());
    expect((await env.say({ do: "check" })).problem?.kind).toBe("setup");
    expect((await env.say({ do: "check" })).problem?.kind).toBe("setup");
    const second = await env.say({ do: "start_over" });
    expect(second).toMatchObject({ step: "offer", offer: { folder: env.folder("little-list-2") } });
    expect(second.moments[0]).toMatchObject({ kind: "started_over", folder: null });

    // With a factory running, nothing of it goes on.
    const id = (await env.say({ do: "agree" })).projectId ?? "";
    const { proposal } = await env.say({ do: "keep_vision" });
    if (!proposal) throw new Error("no proposal");
    await env.say({ do: "create_repository", proposal });
    const third = await env.say({ do: "start_over" });
    expect(third.moments[0]).toMatchObject({
      kind: "started_over",
      folder: env.folder("little-list-2"),
      repository: "octo/little-list-2",
      stopped: true,
    });
    expect(env.server.services.projects.get(id)).toMatchObject({
      killSwitch: true,
      autonomyMode: "assisted",
      archivedAt: null,
    });
    expect(env.server.services.previews.act).toHaveBeenLastCalledWith(id, { action: "stop" });
    expect(third.id).not.toBe(second.id);
    expect(env.repositories.has("octo/little-list-2")).toBe(true);
  });
});

describe("what was cut off between here and GitHub", () => {
  it("switches nothing on over a repository the push never reached", async () => {
    const { proposal } = await env.untilRepository();
    if (!proposal) throw new Error("no proposal");
    // As a server that ended during the push leaves it: a remote, and nothing in it.
    env.pushFails = true;
    await env.say({ do: "create_repository", proposal });
    if (!env.git(env.folder(), "remote"))
      env.git(env.folder(), "remote", "add", "origin", "https://github.com/octo/little-list.git");
    await env.restart();
    const yes = async () => {
      const { connected } = await env.open();
      return connected
        ? env.say({ do: "use_repository", repository: connected.repository })
        : env.say({ do: "create_repository", proposal });
    };
    const project = () => env.server.services.projects.get(env.now().projectId ?? "");
    const refused = async () => {
      expect(await yes()).toMatchObject({ step: "repository", problem: { kind: "setup" } });
      expect(kinds(env.now()).at(-1)).toBe("vision_kept");
      expect(project().autonomyMode).toBe("assisted");
    };
    await refused();
    await refused();
    // Nor with something else in it.
    const there = env.bare("octo/little-list");
    const nothing = env.git(there, "hash-object", "-t", "tree", "-w", "--stdin");
    const ada = ["-c", "user.name=Ada", "-c", "user.email=ada@example.com"];
    const other = env.git(there, ...ada, "commit-tree", nothing, "-m", "Something else");
    env.git(there, "update-ref", "refs/heads/main", other);
    await refused();
    await refused();
    // Once it is really there, the same yes goes on.
    env.git(env.folder(), "push", "--quiet", "--force", there, "HEAD:refs/heads/main");
    expect((await yes()).step).toBe("switch_on");
    expect(project().autonomyMode).toBe("software_factory");
  });

  it("files a change once, though GitHub's answer to it was lost", async () => {
    await env.untilAsk();
    env.losesReply = true;
    expect((await env.say({ do: "ask", text: "Make it green" })).problem?.kind).toBe("issue");
    expect(env.issues).toHaveLength(1);
    const t = await env.say({ do: "check" });
    expect(t.moments.at(-1)).toMatchObject({ kind: "filed", number: 1 });
    expect(env.issues).toHaveLength(1);
    // The factory knows about it too.
    const known = await env.server.services.github.listIssues(t.projectId ?? "");
    expect(known.map((i) => i.number)).toEqual([1]);
  });
});

describe("one that was abandoned", () => {
  const pass = (minutes: number) => vi.advanceTimersByTimeAsync(minutes * 60_000);
  // Time goes on as always, and `pass` jumps ahead, with every timer set from here on.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
  });

  it("looks for what is missing on this computer only when it is asked to", async () => {
    env.signedIn = false;
    await env.open();
    await env.say({ do: "agree" });
    env.ran.length = 0;
    const { settings, store } = env.server.services;
    // It is on screen, and things happen in other projects.
    env.server.services.tutorial.read();
    settings.update({ setup: { completed: true } });
    store.append([
      { type: "project.archived", sessionId: null, payload: { projectId: "p-other" } },
    ]);
    await pass(5);
    await env.restart();
    env.server.services.tutorial.read();
    await pass(5);
    expect(env.ran.filter((c) => c.startsWith("node"))).toEqual([]);
    await env.say({ do: "check" });
    expect(env.ran.filter((c) => c.startsWith("node"))).toHaveLength(1);
  });

  it("does nothing while nobody has it open, and is brought up to date when they are back", async () => {
    const id = await env.untilAsk();
    env.runApp(false);
    await env.restart();
    const { previews, factory } = env.server.services;
    vi.mocked(previews.status).mockClear();
    await factory.setKillSwitch(id, true);
    await factory.setKillSwitch(id, false);
    await pass(10);
    expect(previews.status).not.toHaveBeenCalled();
    expect(previews.act).not.toHaveBeenCalled();
    // Reading it is having it open.
    await env.request("/tutorial");
    await vi.waitFor(() => expect(previews.act).toHaveBeenCalledWith(id, { action: "prepare" }));
  });

  it("goes on with a step that is under way, also without anyone there", async () => {
    const id = await env.untilAsk();
    await env.say({ do: "ask", text: "Make it green" });
    const set = env.takenOn(id);
    await env.restart();
    set({ stage: "building" });
    await vi.waitFor(() => expect(kinds(env.now()).at(-1)).toBe("picked_up"));
  });
});

describe("the app, stopped by the person", () => {
  it("stays stopped, also over a restart, until they start it", async () => {
    const id = await env.untilAsk();
    const preview = (action: "stop") => env.request(`/projects/${id}/factory/preview`, { action });
    env.runApp(false);
    expect((await preview("stop")).status).toBe(200);
    expect(await env.look()).toMatchObject({ appStopped: true, appUrl: null, step: "ask" });
    await env.restart();
    expect(await env.open()).toMatchObject({ appStopped: true });
    await env.look();
    expect(env.server.services.previews.act).not.toHaveBeenCalled();

    // A change can still be made; to see it live, the app has to run.
    await env.say({ do: "ask", text: "Make it green" });
    const set = env.takenOn(id);
    const pr = { number: 2, url: "https://github.com/octo/little-list/pull/2", state: "merged" };
    const merged = { mergedAt: new Date().toISOString(), mergeSha: "second" };
    set({ stage: "watching", pr: pr as never, ...merged });
    expect((await env.look()).problem?.kind).toBe("app_stopped");
    expect(await env.say({ do: "start_app" })).toMatchObject({ appStopped: false, problem: null });
    expect(env.server.services.previews.act).toHaveBeenCalledWith(id, { action: "prepare" });
    env.runApp();
    env.app = { ...env.app, sha: "second" };
    expect((await env.look()).step).toBe("look");
  });
});

describe("a dark factory the person switched back", () => {
  it("is not made dark again, whatever they switch on later", async () => {
    const id = await env.untilAsk();
    await env.say({ do: "ask", text: "Make it green" });
    const pr = { number: 2, url: "https://github.com/octo/little-list/pull/2", state: "merged" };
    const merged = { mergedAt: new Date().toISOString(), mergeSha: "second" };
    env.takenOn(id)({ stage: "watching", pr: pr as never, ...merged });
    env.app = { ...env.app, sha: "second" };
    await env.look();
    await env.say({ do: "looked" });
    expect((await env.say({ do: "go_dark" })).step).toBe("scout");
    const { factory, projects } = env.server.services;
    const { factoryLimits: limits } = projects.get(id);
    await factory.setMode(id, { mode: "software_factory", limits });
    expect(await env.look()).toMatchObject({ step: "stop" });
    expect(kinds(env.now()).at(-1)).toBe("dark_off");
    await factory.setMode(id, { mode: "assisted" });
    expect((await env.look()).problem?.kind).toBe("switched_off");
    await env.say({ do: "check" });
    expect(projects.get(id).autonomyMode).toBe("software_factory");
  });
});

describe("limits the person has set for the project themselves", () => {
  it("are never loosened unasked, also when they are from before it was a factory", async () => {
    const { proposal, projectId } = await env.untilRepository();
    const { factory, projects } = env.server.services;
    const id = projectId ?? "";
    const own = {
      ...projects.get(id).factoryLimits,
      dailyBudget: { usd: 2 },
      maxMergesPerDay: 1,
      autoMerge: false,
    };
    await factory.setMode(id, { mode: "assisted", limits: own });
    if (!proposal) throw new Error("no proposal");
    // Not a factory yet: they are asked before it becomes one.
    expect(await env.say({ do: "create_repository", proposal })).toMatchObject({
      step: "switch_on",
      problem: { kind: "own_settings" },
      limits: { usd: 2, tokens: null, autoMerge: false },
    });
    expect(projects.get(id)).toMatchObject({ autonomyMode: "assisted", factoryLimits: own });
    await env.say({ do: "settings", choice: "keep" });
    expect(projects.get(id)).toMatchObject({
      autonomyMode: "software_factory",
      factoryLimits: own,
    });

    // The offer's change what the question named, and nothing else of theirs.
    await factory.setMode(id, { mode: "assisted", limits: own });
    await env.say({ do: "start_over" });
    await env.untilRepository();
    const next = env.now().projectId ?? "";
    await factory.setMode(next, { mode: "assisted", limits: own });
    const again = env.now().proposal;
    if (!again) throw new Error("no proposal");
    await env.say({ do: "create_repository", proposal: again });
    await env.say({ do: "settings", choice: "offered" });
    expect(projects.get(next).factoryLimits).toEqual({
      ...own,
      dailyBudget: { usd: 5, tokens: 10_000_000 },
      itemBudget: { usd: 3, tokens: 6_000_000 },
      autoMerge: true,
    });
  });
});

describe("a server that stops", () => {
  it("waits for a look that is under way", async () => {
    const unhandled: unknown[] = [];
    const note = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", note);
    env.signedIn = false;
    await env.open();
    await env.say({ do: "agree" });
    let go = () => {};
    const held = new Promise<void>((done) => {
      go = done;
    });
    env.before = (command) => (command === "node" ? held : Promise.resolve());
    const open = env.server.services.tutorial.open();
    await vi.waitFor(() => expect(env.ran.at(-1)).toBeDefined());
    let closed = false;
    const closing = env.server.close().then(() => {
      closed = true;
    });
    await new Promise((done) => setTimeout(done, 100));
    expect(closed).toBe(false);
    go();
    await Promise.all([open, closing]);
    await new Promise((done) => setTimeout(done, 20));
    process.off("unhandledRejection", note);
    expect(unhandled).toEqual([]);
    env.before = async () => {};
    writeFileSync(join(env.home, "stopped"), "");
    await env.start();
  });
});
