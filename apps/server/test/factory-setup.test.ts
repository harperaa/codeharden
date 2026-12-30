import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, SetupEnv } from "./support/setup-env";

/**
 * Setting a factory up through the orchestrator's tools (§10.1). What an agent must never do on
 * its own word: create a GitHub repository, publish one that was agreed to as private, or write
 * over a person's vision. `factory-setup-files.test.ts` has what may be committed and pushed,
 * `factory-setup-mode.test.ts` switching a factory on.
 */
const REPOSITORY = "create_github_repository";
const YES = "Create private octo/to-do";
const PUSH = "Push to private octo/to-do";

let env: SetupEnv;
beforeEach(async () => {
  env = await SetupEnv.start();
});
afterEach(() => env.close());

const pushes = () => env.commands.filter((c) => c.includes(" push "));

describe("creating the GitHub repository", () => {
  it("creates nothing on any other answer, or on an agent's", async () => {
    const { projectId } = await env.committedApp();
    for (const given of [["Create public octo/to-do"], [YES, "but as tasks"]]) {
      const before = env.questions();
      const proposed = env.call(REPOSITORY, { projectId });
      await env.answer(await env.nextQuestion(before), given);
      expect(JSON.parse((await proposed).text)).toEqual({
        status: "declined",
        answer: given.join(", "),
      });
    }
    // A project manager can answer other agents' questions, never this one.
    const proposed = env.call(REPOSITORY, { projectId });
    const requestId = (await env.nextQuestion()).requestId ?? "";
    const byPm = { kind: "answer" as const, answers: { q1: [YES] } };
    await env.services.questions.respond("orc", requestId, byPm, "pm");
    expect(JSON.parse((await proposed).text)).toMatchObject({ status: "declined" });
    expect(env.repositories.size).toBe(0);
    expect(pushes()).toHaveLength(0);
  });

  it("holds a yes to the name and visibility it was given for", async () => {
    const { projectId } = await env.committedApp();
    const question = await env.askLater(REPOSITORY, { projectId });
    // Still open: asking again neither creates nor asks twice.
    expect(await env.done(REPOSITORY, { projectId })).toEqual({ status: "pending" });
    expect(env.questions()).toHaveLength(1);
    await env.answer(question, [YES]);

    // The yes was to a private to-do: a public one and another name are new questions.
    await env.askLater(REPOSITORY, { projectId, visibility: "public" });
    await env.askLater(REPOSITORY, { projectId, name: "tasks" });
    expect(env.repositories.size).toBe(0);

    expect(await env.done(REPOSITORY, { projectId })).toMatchObject({ status: "created" });
    expect([...env.repositories]).toMatchObject([["octo/to-do", { private: true }]]);
  });

  it("pushes to the repository it made when the first push failed, never to a changed one", async () => {
    const { projectId, path } = await env.committedApp();
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    env.pushFails = true;
    expect(await env.refused(REPOSITORY, { projectId })).toContain("no route to host");
    expect(git(path, "remote")).toBe("");

    env.pushFails = false;
    env.repositories.set("octo/to-do", { ...env.repositories.get("octo/to-do"), private: false });
    expect(await env.refused(REPOSITORY, { projectId })).toContain("public");
    expect(pushes()).toHaveLength(1);

    env.repositories.set("octo/to-do", { ...env.repositories.get("octo/to-do"), private: true });
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [PUSH]);
    expect(await env.done(REPOSITORY, { projectId })).toMatchObject({ status: "created" });
  });
});
