import { type AutonomyMode, type FactoryLimits, Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verificationOf } from "../src/harden/verification/routes";
import { SetupEnv } from "./support/setup-env";

/**
 * Letting a factory do more by itself (§10.1): on, dark, merging without anyone, spending more.
 * An agent may have read a stranger's issue in the very turn the user started, so every call here
 * is in the user's own turn, and still only their own answer to exactly that switches anything.
 */
const TOOL = "set_autonomy_mode";

let env: SetupEnv;
let projectId: string;
beforeEach(async () => {
  env = await SetupEnv.start();
  ({ projectId } = await env.committedApp());
});
afterEach(() => env.close());

/** The project on GitHub in this mode, as a person set it up. */
function onGithub(autonomyMode: AutonomyMode, limits: Partial<FactoryLimits> = {}) {
  const project = env.services.projects.get(projectId);
  const github = {
    owner: "octo",
    repo: "to-do",
    remoteUrl: "https://github.com/octo/to-do.git",
    defaultBranch: "main",
  };
  const factoryLimits = { ...project.factoryLimits, ...limits };
  const next = Project.parse({ ...project, kind: "github", github, autonomyMode, factoryLimits });
  env.services.store.append([
    { type: "project.updated", sessionId: null, payload: { project: next } },
  ]);
  // On by default, it would need words of its own to leave a factory mode, which
  // `harden-owner-factory-asks.test.ts` tests; this file is about the cards.
  verificationOf(env.services).setMode(projectId, false);
}

const now = () => {
  const { autonomyMode, factoryLimits } = env.services.projects.get(projectId);
  const { autoMerge, dailyBudget } = factoryLimits;
  return { mode: autonomyMode, autoMerge, dailyBudget };
};

describe("letting a factory do more by itself", () => {
  it("asks nobody while something is missing", async () => {
    onGithub("assisted");
    expect(await env.refused(TOOL, { projectId, mode: "dark_factory" })).toContain("daily budget");
    expect(env.questions()).toHaveLength(0);
  });

  it("changes nothing until the person says yes to a card that says all of it", async () => {
    onGithub("assisted");
    // What a stranger's issue could talk an agent into.
    const steered = { projectId, mode: "dark_factory", autoMerge: true, dailyBudgetUsd: 500 };
    const yes = "Turn on the dark factory: merges by itself, $500 daily budget";
    for (const given of [
      ["Not now"],
      ["yes"],
      ["Turn on the dark factory: you merge, $500 daily budget"],
      [yes, "but only $5"],
    ]) {
      const asked = env.questions();
      const proposed = env.call(TOOL, steered);
      const question = await env.nextQuestion(asked);
      for (const said of ["Turn on the dark factory for the project “To-do”?", "scout", yes])
        expect(env.card(question)).toContain(said);
      expect(env.card(question)).toContain("What passes every check merges by itself");
      expect(now()).toEqual({ mode: "assisted", autoMerge: false, dailyBudget: {} });
      await env.answer(question, given);
      expect(JSON.parse((await proposed).text)).toEqual({
        status: "declined",
        answer: given.join(", "),
      });
    }
    expect(now()).toEqual({ mode: "assisted", autoMerge: false, dailyBudget: {} });
  });

  it("holds a yes to the mode, merging and budget it was given for, once", async () => {
    // Auto-merge was on once: that alone never turns it on again.
    onGithub("assisted", { autoMerge: true });
    const on = { projectId, mode: "software_factory", dailyBudgetUsd: 10 };
    const question = await env.askLater(TOOL, on);
    expect(env.card(question)).toContain("You merge every pull request");
    await env.answer(question, ["Turn on the software factory: you merge, $10 daily budget"]);

    await env.askLater(TOOL, { ...on, dailyBudgetUsd: 50 });
    await env.askLater(TOOL, { ...on, autoMerge: true });
    await env.askLater(TOOL, { ...on, mode: "dark_factory" });
    expect(now().mode).toBe("assisted");

    expect(await env.done(TOOL, on)).toMatchObject({
      status: "switched",
      mode: "software_factory",
      dailyBudget: { usd: 10 },
      autoMerge: false,
    });
    // Down at once, and up again is asked again.
    await env.done(TOOL, { projectId, mode: "assisted" });
    await env.askLater(TOOL, on);
    expect(now().mode).toBe("assisted");
  });

  it("asks for each step up while it runs, and for none of the steps down", async () => {
    onGithub("software_factory", { dailyBudget: { usd: 10, tokens: 1_000_000 } });
    const running = { projectId, mode: "software_factory" };
    const card = env.card(await env.askLater(TOOL, { ...running, dailyBudgetUsd: 20 }));
    // Another limit the person set stays, and the card says what it is now.
    expect(card).toContain("Its daily budget is $20 or 1,000,000 tokens");
    expect(card).toContain("its daily budget is $10 or 1,000,000 tokens");
    await env.askLater(TOOL, { ...running, autoMerge: true });
    await env.askLater(TOOL, { projectId, mode: "dark_factory" });
    const before = { mode: "software_factory", autoMerge: false };
    expect(now()).toEqual({ ...before, dailyBudget: { usd: 10, tokens: 1_000_000 } });

    onGithub("dark_factory", { autoMerge: true });
    const asked = env.questions().length;
    await env.done(TOOL, { projectId, mode: "dark_factory", dailyBudgetUsd: 5 });
    await env.done(TOOL, { projectId, mode: "dark_factory", autoMerge: false });
    await env.done(TOOL, running);
    expect(now()).toEqual({ ...before, dailyBudget: { usd: 5, tokens: 1_000_000 } });
    await env.done(TOOL, { projectId, mode: "manual" });
    expect(now().mode).toBe("manual");
    expect(env.questions()).toHaveLength(asked);
  });

  it("asks before a project leaves manual mode, whose schedules then run again", async () => {
    await env.done(TOOL, { projectId, mode: "manual" });
    const card = env.card(await env.askLater(TOOL, { projectId, mode: "assisted" }));
    expect(card).toContain("Its schedules and event triggers, paused in manual mode, run again");
    expect(now().mode).toBe("manual");
  });

  it("doesn't use a yes for a project that changed since the question", async () => {
    onGithub("software_factory", { dailyBudget: { usd: 10 } });
    const more = { projectId, mode: "software_factory", dailyBudgetUsd: 20 };
    const proposed = env.call(TOOL, more);
    const question = await env.nextQuestion();
    // Meanwhile the person turned it off in the app.
    onGithub("assisted");
    await env.answer(question, ["Change the software factory: you merge, $20 daily budget"]);
    expect((await proposed).text).toContain("changed since the question was asked");
    expect(now().mode).toBe("assisted");
    await env.askLater(TOOL, more);
    expect(now().mode).toBe("assisted");
  });
});
