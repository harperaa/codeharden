import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GH_TOKEN, git, SetupEnv, VISION } from "./support/setup-env";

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
  it("asks the person what exactly, and creates and pushes that only on their yes", async () => {
    const { projectId, path } = await env.committedApp();
    expect(await env.done("factory_setup_status", { projectId })).toMatchObject({
      github: { connected: true, login: "octo", repository: null },
      vision: { exists: true, committed: true },
      missing: ["repository", "mode"],
    });

    const proposed = env.call(REPOSITORY, { projectId });
    const question = await env.nextQuestion();
    expect(env.repositories.size).toBe(0);
    expect(env.card(question)).toContain("Create the private GitHub repository “octo/to-do”");
    expect(env.card(question)).toContain("1 commit on the branch “main”, 3 files");
    expect(env.card(question)).toContain("Only you and people you invite can see it");

    await env.answer(question, [YES]);
    expect(JSON.parse((await proposed).text)).toMatchObject({
      status: "created",
      repository: "octo/to-do",
      visibility: "private",
    });
    expect([...env.repositories]).toMatchObject([["octo/to-do", { private: true }]]);
    expect(git(env.bare("octo/to-do"), "rev-parse", "main")).toBe(git(path, "rev-parse", "HEAD"));
    // The commit is the person's own, with nobody else's name on it.
    expect(git(path, "log", "-1", "--format=%an <%ae>|%cn|%B")).toBe(
      "Ada <ada@example.com>|Ada|Initial commit",
    );
    expect(await env.done("factory_setup_status", { projectId })).toMatchObject({
      github: { repository: "octo/to-do" },
      missing: ["mode"],
    });
    expect(env.commands.join("\n")).not.toContain(GH_TOKEN);
  });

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

  it("finishes the same repository after the server ended during the push", async () => {
    const { projectId, path } = await env.committedApp();
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    const pushing = new Promise<void>((started) => {
      env.intercept = (_, args) => {
        if (!args.includes("push")) return undefined;
        started();
        return new Promise(() => {});
      };
    });
    void env.call(REPOSITORY, { projectId }).catch(() => undefined);
    await pushing;
    env.intercept = undefined;
    // Not on GitHub before GitHub has its commits.
    expect(git(path, "remote")).toBe("");
    await env.restart();
    expect(await env.done("factory_setup_status", { projectId })).toMatchObject({
      github: { repository: null },
      missing: ["repository", "mode"],
    });

    const question = await env.askLater(REPOSITORY, { projectId });
    expect(env.card(question)).toContain("which CodeDen started for it earlier");
    await env.answer(question, [PUSH]);
    expect(await env.done(REPOSITORY, { projectId })).toMatchObject({ status: "created" });
    expect([...env.repositories.keys()]).toEqual(["octo/to-do"]);
    expect(git(env.bare("octo/to-do"), "rev-parse", "main")).toBe(git(path, "rev-parse", "HEAD"));
    expect(await env.refused(REPOSITORY, { projectId })).toContain("on GitHub already");
  });

  it("goes by its own record of what it started, never by the project's settings", async () => {
    const { projectId, path } = await env.committedApp();
    // Somebody's repository, and a project that says it is CodeDen's.
    env.repositories.set("octo/famous", { private: false });
    git(path, "config", "codeden.repository", "octo/famous");
    const famous = { projectId, name: "famous", visibility: "public" };
    expect(await env.refused(REPOSITORY, famous)).toContain("already exists on GitHub");

    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    env.pushFails = true;
    await env.refused(REPOSITORY, { projectId });
    env.pushFails = false;
    // Deleted, and made again by someone else: the same name, and another repository.
    env.repositories.set("octo/to-do", { private: true, id: 7 });
    expect(await env.refused(REPOSITORY, { projectId })).toContain("already exists on GitHub");
  });

  it("asks again when somebody filled the repository a push failed for", async () => {
    const { projectId } = await env.committedApp();
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    env.pushFails = true;
    await env.refused(REPOSITORY, { projectId });
    env.pushFails = false;
    const there = env.bare("octo/to-do");
    const nothing = git(there, "hash-object", "-t", "tree", "-w", "--stdin");
    const fill = (branch: string) =>
      git(
        there,
        "update-ref",
        `refs/heads/${branch}`,
        git(there, "commit-tree", nothing, "-m", "x"),
      );
    fill("theirs");

    const { factorySetup } = env.services;
    const proposal = await factorySetup.proposeRepository(projectId, { visibility: "private" });
    await expect(factorySetup.createAgreed(proposal)).rejects.toMatchObject({
      code: "repository_not_empty",
    });
    // And once more while they look at the card that says so.
    const proposed = env.call(REPOSITORY, { projectId });
    const first = await env.nextQuestion();
    expect(env.card(first)).toContain("It isn't empty: it has the branch “theirs”");
    fill("more");
    await env.answer(first, [PUSH]);
    expect((await proposed).text).toContain("changed on GitHub since the question");
    const question = await env.askLater(REPOSITORY, { projectId });
    expect(env.card(question)).toContain("it has the branch “more”");
    expect(git(there, "for-each-ref", "refs/heads/main")).toBe("");
    await env.answer(question, [PUSH]);
    expect(await env.done(REPOSITORY, { projectId })).toMatchObject({ isNew: false });
  });

  it("isn't taken for connected while GitHub has none of its commits", async () => {
    const { projectId, path } = await env.committedApp();
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    env.pushFails = true;
    await env.refused(REPOSITORY, { projectId });
    env.pushFails = false;
    git(path, "remote", "add", "origin", "https://github.com/octo/to-do.git");
    expect(await env.done("factory_setup_status", { projectId })).toMatchObject({
      missing: ["repository", "mode"],
    });
    const { factorySetup } = env.services;
    const proposal = await factorySetup.proposeRepository(projectId, { visibility: "private" });
    expect(await factorySetup.createAgreed(proposal)).toMatchObject({ status: "created" });
    expect([...env.repositories.keys()]).toEqual(["octo/to-do"]);
    await expect(factorySetup.createAgreed(proposal)).rejects.toMatchObject({ code: "connected" });
  });

  it("uses a yes up when the try it was given for fails before anything exists", async () => {
    const { projectId } = await env.committedApp();
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    // The sign-in lapses between the proposal and the yes being carried out.
    const { github } = env.services;
    const connection = github.connection.bind(github);
    for (const worked of [0, 1, 2]) {
      let reads = 0;
      github.connection = async () =>
        reads++ < worked
          ? connection()
          : { connected: false, source: null, login: null, message: "Signed out" };
      expect(await env.refused(REPOSITORY, { projectId })).toContain("Signed out");
      github.connection = connection;
      const question = await env.askLater(REPOSITORY, { projectId });
      expect(env.repositories.size).toBe(0);
      await env.answer(question, [YES]);
    }
  });

  it("asks again when the repository a push failed for was deleted, then makes a new one", async () => {
    const { projectId } = await env.committedApp();
    await env.answer(await env.askLater(REPOSITORY, { projectId }), [YES]);
    env.pushFails = true;
    await env.refused(REPOSITORY, { projectId });
    env.pushFails = false;
    env.repositories.clear();

    // Their yes was to the one that is gone.
    const question = await env.askLater(REPOSITORY, { projectId });
    expect(env.card(question)).toContain("Create the private GitHub repository");
    expect(env.repositories.size).toBe(0);
    await env.answer(question, [YES]);
    expect(await env.done(REPOSITORY, { projectId })).toMatchObject({ status: "created" });
  });

  it("doesn't promise that a private repository of an organization is only theirs", async () => {
    const { projectId } = await env.committedApp();
    const card = env.card(await env.askLater(REPOSITORY, { projectId, owner: "acme" }));
    expect(card).toContain("acme/to-do");
    expect(card).toContain("The owners of acme can always see it");
    expect(card).not.toContain("Only you");
  });
});

describe("steps that need the user's own message", () => {
  it("are refused in a turn it didn't start", async () => {
    const { projectId, path } = await env.committedApp();
    env.turnBy("codeden");
    for (const [name, args] of [
      ["create_app_project", { name: "Other" }],
      ["write_vision", { projectId, contents: "## Goals\n- Something else\n" }],
      ["commit_project", { projectId }],
      [REPOSITORY, { projectId }],
      ["set_autonomy_mode", { projectId, mode: "manual" }],
    ] as const) {
      expect(await env.refused(name, args), name).toContain("wasn't started by their own message");
    }
    expect(env.questions()).toHaveLength(0);
    expect(existsSync(join(env.home, "projects", "other"))).toBe(false);
    expect(readFileSync(join(path, ".codeden", "VISION.md"), "utf8")).toBe(VISION);
    expect(env.services.projects.get(projectId).autonomyMode).toBe("assisted");
  });

  it("never write over a vision that wasn't read as it is now", async () => {
    const { projectId, path } = await env.committedApp();
    const file = join(path, ".codeden", "VISION.md");
    const contents = VISION.replace("Add and tick off tasks", "Share a list");
    expect(await env.refused("write_vision", { projectId, contents })).toContain("Read it first");

    const { version } = await env.done("read_vision", { projectId });
    const theirs = `${VISION}\n## Out of scope\n- Accounts\n`;
    writeFileSync(file, theirs);
    await env.refused("write_vision", { projectId, contents, basedOn: version });
    expect(readFileSync(file, "utf8")).toBe(theirs);

    const now = await env.done("read_vision", { projectId });
    await env.done("write_vision", { projectId, contents, basedOn: now.version });
    expect(readFileSync(file, "utf8")).toBe(contents);
  });
});
