import { type AutonomyMode, Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARDEN_ADD_CI, HARDEN_CI_OFF } from "../src/harden/factory-setup-ci";
import type { CiExpectation } from "../src/services/factory/ci-policy";
import { SetupEnv } from "./support/setup-env";

/**
 * A factory set up in a project without CI, while "Require CI" is on: the setup says so, and only
 * the person's own answer turns the setting off (`harden/factory-setup-ci.ts`).
 */
const TOOL = "choose_missing_ci";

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

/** The project on GitHub in this mode, and what GitHub says about its CI. */
function onGithub(autonomyMode: AutonomyMode, ci: CiExpectation | Error) {
  const project = env.services.projects.get(projectId);
  const github = {
    owner: "octo",
    repo: "to-do",
    remoteUrl: "https://github.com/octo/to-do.git",
    defaultBranch: "main",
  };
  const factoryLimits = { ...project.factoryLimits, dailyBudget: { usd: 10 } };
  const next = Project.parse({ ...project, kind: "github", github, autonomyMode, factoryLimits });
  env.services.store.append([
    { type: "project.updated", sessionId: null, payload: { project: next } },
  ]);
  const says = vi.spyOn(env.services.factory.ctx.github, "ciExpectation");
  if (ci instanceof Error) says.mockRejectedValue(ci);
  else says.mockResolvedValue(ci);
}

const requiresCi = () => env.services.factory.ctx.store.loopOrNew(projectId).tuning.requireCi;
const missing = () => env.services.factorySetup.ci.isMissing(projectId);

describe("a factory without CI", () => {
  it("is noticed only when it is on, requires CI, and GitHub is sure there is none", async () => {
    expect(await missing()).toBe(false);
    onGithub("assisted", "absent");
    expect(await missing()).toBe(false);
    for (const other of ["required", "configured", "unknown", new Error("no answer")] as const) {
      onGithub("software_factory", other);
      expect(await missing()).toBe(false);
    }
    onGithub("software_factory", "absent");
    expect(await missing()).toBe(true);
    const { setMode } = env.services.factory;
    const off = { mode: "software_factory", tuning: { requireCi: false } } as const;
    await setMode.call(env.services.factory, projectId, off);
    expect(await missing()).toBe(false);
  });

  it("is said by the setup's tools", async () => {
    onGithub("software_factory", "absent");
    const says = expect.stringContaining("has no CI workflow");
    expect(await env.done("factory_setup_status", { projectId })).toMatchObject({ ci: says });
    const same = { projectId, mode: "software_factory" };
    expect(await env.done("set_autonomy_mode", same)).toMatchObject({ ci: says });
    onGithub("software_factory", "configured");
    expect(await env.done("set_autonomy_mode", same)).not.toHaveProperty("ci");
    expect(await env.refused(TOOL, { projectId })).toContain("nothing to choose");
    expect(env.questions()).toHaveLength(0);
  });

  it("goes on without CI only on the person's own answer", async () => {
    onGithub("software_factory", "absent");
    const answered = async (given: string[]) => {
      const asked = env.questions();
      const proposed = env.call(TOOL, { projectId });
      const question = await env.nextQuestion(asked);
      const card = env.card(question);
      for (const said of ["no CI workflow", HARDEN_ADD_CI, "“To-do”"]) expect(card).toContain(said);
      expect(requiresCi()).toBe(true);
      await env.answer(question, given);
      return JSON.parse((await proposed).text) as { status: string };
    };
    expect(await answered([HARDEN_ADD_CI])).toMatchObject({
      status: "add_ci",
      next: expect.stringMatching(
        /first issue.*may need them to merge it, even with auto-merge on/,
      ),
    });
    expect(await answered(["Not now"])).toEqual({ status: "declined", answer: "Not now" });
    expect(await answered([HARDEN_CI_OFF, "but not yet"])).toMatchObject({ status: "declined" });
    expect(requiresCi()).toBe(true);

    expect(await answered([HARDEN_CI_OFF])).toEqual({ status: "turned_off" });
    expect(requiresCi()).toBe(false);
    // Nothing else about the factory changed.
    expect(env.services.projects.get(projectId)).toMatchObject({
      autonomyMode: "software_factory",
      factoryLimits: { dailyBudget: { usd: 10 }, autoMerge: false },
    });
  });

  it("reads an answer that came after the tool returned, and none in another's turn", async () => {
    onGithub("software_factory", "absent");
    const question = await env.askLater(TOOL, { projectId });
    await env.answer(question, [HARDEN_CI_OFF]);
    expect(requiresCi()).toBe(true);
    env.turnBy("codeden");
    expect(await env.refused(TOOL, { projectId })).toContain("only when the user asks");
    expect(requiresCi()).toBe(true);
    env.turnBy("user");
    expect(await env.done(TOOL, { projectId })).toEqual({ status: "turned_off" });
    expect(requiresCi()).toBe(false);
  });
});
