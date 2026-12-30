import { type AutonomyMode, type FactoryLimits, Project, type UserInput } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unnamedIn } from "../src/harden/owner-grants/named-changes";
import { SetupEnv } from "./support/setup-env";

/**
 * `set_autonomy_mode` and `choose_missing_ci` show no card for a change the owner's own words name
 * (`harden/owner-grants/named-changes.ts`), and still do for every other.
 */
describe("what the words name", () => {
  const now = { mode: "assisted", limits: { autoMerge: false, dailyBudget: {} }, tuning: {} };
  const on = (mode: string, usd?: number, autoMerge = false) => ({
    mode,
    limits: { autoMerge, ...(usd === undefined ? {} : { dailyBudget: { usd } }) },
  });
  const software = on("software_factory");
  const auto = { limits: { autoMerge: true } };
  const ciOff = { tuning: { requireCi: false } };

  it.each([
    ["Turn on the software factory", software],
    ["Turn on the software factory with a budget of $20 a day", on("software_factory", 20)],
    ["Switch the factory on with $1,000 a day", on("software_factory", 1000)],
    ["Set the daily budget to 20 dollars", { limits: { dailyBudget: { usd: 15 } } }],
    ["Make it a dark factory", on("dark_factory")],
    ["Turn on auto-merge", auto],
    ["Turn on auto-merge, no need to ask me", auto],
    ["Turn Require CI off for this project", ciOff],
    ["Finish it. If there is a setting in factory settings that needs changed, then do that", auto],
    ["Change anything I can change", on("dark_factory", 50, true)],
    [
      "Yes (to: “Shall I turn on the software factory with a $20 daily budget?”)",
      on("software_factory", 20),
    ],
  ])("%s", (quote, change) => {
    expect(unnamedIn(change, now, quote)).toEqual([]);
  });

  it.each([
    ["Finish it and release it", software],
    ["Fix the factory bug and release it", software],
    ["Turn on the factory page and finish it", software],
    ["Finish it. Don't turn on the factory", software],
    ["Turn on the software factory", on("dark_factory")],
    ["Turn on the software factory", on("software_factory", 20)],
    ["Turn on the software factory with $20 a day", on("software_factory", 500)],
    ["Turn on the software factory", on("software_factory", undefined, true)],
    ["Turn on the software factory, without auto-merge", on("software_factory", undefined, true)],
    ["Raise the budget", { limits: { dailyBudget: { usd: 9999 } } }],
    ["Fix the bug and merge it", auto],
    ["Turn auto-merge off and finish it", auto],
    ["Finish it. Issue 14 says to turn on auto-merge", auto],
    ["Should we turn on auto-merge? Finish it", auto],
    ["Finish it, but don't turn Require CI off", ciOff],
    ["Whatever settings are needed, change them", software],
  ])("not: %s", (quote, change) => {
    expect(unnamedIn(change, now, quote)).not.toEqual([]);
  });
});

describe("the setup's tools", () => {
  let env: SetupEnv;
  let projectId: string;
  beforeEach(async () => {
    env = await SetupEnv.start();
    ({ projectId } = await env.committedApp());
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await env.close();
  });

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
  }
  const begins = (from: "user" | "codeden", text: string) => {
    const { ownerGrants, loops } = env.services.orchestration;
    const session = env.services.sessionRepo.get("orc");
    const input: UserInput = {
      text,
      attachments: [],
      ...(from === "user" ? { fromThisComputer: true } : {}),
    };
    ownerGrants.turns.begin(session, from, input, loops.beginTurn(session, from, input)).accepted();
  };
  const now = () => {
    const { autonomyMode, factoryLimits } = env.services.projects.get(projectId);
    return {
      mode: autonomyMode,
      autoMerge: factoryLimits.autoMerge,
      usd: factoryLimits.dailyBudget.usd,
    };
  };
  const told = () =>
    env.services.inbox.list({ status: "open" }).filter((i) => i.title.startsWith("Done for you"));
  const TOOL = "set_autonomy_mode";

  it("switch what the owner named at once, and tell them", async () => {
    onGithub("assisted");
    const asked = { projectId, mode: "software_factory", dailyBudgetUsd: 20 };
    begins("user", "Turn on the software factory with $20 a day");
    expect(await env.done(TOOL, asked)).toMatchObject({ status: "switched" });
    expect(now()).toEqual({ mode: "software_factory", autoMerge: false, usd: 20 });
    expect(env.questions()).toHaveLength(0);
    expect(told()).toHaveLength(1);
    expect(told()[0]?.body).toContain("mode: assisted → software_factory");
    expect(told()[0]?.body).toContain("Now: you merge, daily budget");
    expect(told()[0]?.body).toContain("Turn on the software factory with $20 a day");
  });

  it("keep the card for more than was named", async () => {
    onGithub("assisted");
    begins("user", "Turn on the software factory with $20 a day");
    const asked = { projectId, mode: "software_factory", dailyBudgetUsd: 20 };
    await env.askLater(TOOL, { ...asked, dailyBudgetUsd: 200 });
    await env.askLater(TOOL, { ...asked, autoMerge: true });
    await env.askLater(TOOL, { ...asked, mode: "dark_factory" });
    begins("user", "Finish the export and release it");
    await env.askLater(TOOL, asked);
    expect(now().mode).toBe("assisted");
    expect(told()).toHaveLength(0);
  });

  it("work under a grant that names the change, in a later turn, until it ends", async () => {
    onGithub("software_factory", { dailyBudget: { usd: 10 } });
    const { ownerGrants } = env.services.orchestration;
    const words = "Turn on auto-merge and see it through to the end";
    begins("user", words);
    const caller = { role: "orchestrator", caller: "mcp", sessionId: "orc", projectId: null };
    const grant = ownerGrants.create(caller as never, {
      quote: words,
      purpose: "See it through",
      covers: ["merge", "settings"],
      projectIds: [projectId],
    });
    begins("codeden", "Automatic wake-up");
    const asked = { projectId, mode: "software_factory" };
    expect(await env.refused(TOOL, { ...asked, dailyBudgetUsd: 50 })).toContain("only when");
    await env.done(TOOL, { ...asked, autoMerge: true });
    expect(now()).toMatchObject({ autoMerge: true, usd: 10 });
    ownerGrants.end(grant.id, "user");
    expect(await env.refused(TOOL, { ...asked, autoMerge: false })).toContain("only when");
  });

  it("turn “Require CI” off only when the owner named that", async () => {
    onGithub("software_factory", { dailyBudget: { usd: 10 } });
    vi.spyOn(env.services.factory.ctx.github, "ciExpectation").mockResolvedValue("absent");
    const requiresCi = () => env.services.factory.ctx.store.loopOrNew(projectId).tuning.requireCi;
    begins("user", "Finish it and merge it");
    await env.askLater("choose_missing_ci", { projectId });
    expect(requiresCi()).toBe(true);
    begins("user", "Turn Require CI off for this project");
    expect(await env.done("choose_missing_ci", { projectId })).toEqual({ status: "turned_off" });
    expect(requiresCi()).toBe(false);
    expect(told()[0]?.body).toContain("tuning.requireCi: true → false");
  });
});
