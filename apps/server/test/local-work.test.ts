import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type NewEvent, type Project, ReviewVerdict, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sampleSession } from "./helpers";
import { APPROVE, factorySteps } from "./support/factory-steps";
import { waitUntil } from "./support/harness";
import { createLocalEnv, type LocalEnv } from "./support/local-env";

/** Work of a project without GitHub (§9, Local projects), on a real repository. */

let env: LocalEnv;
beforeEach(() => {
  env = createLocalEnv();
});
afterEach(() => env.close());

const { enable, tick } = factorySteps(() => env);
const file = (name: string) => readFileSync(join(env.app, name), "utf8");
const main = () => env.git("rev-parse", "main");

let made = 0;
/** A session whose agent committed these files on a branch of its own. */
function agent(files: Record<string, string>): Session {
  const id = `s-${++made}`;
  const worktreePath = join(env.dir, "wt", id);
  const session: Session = {
    ...sampleSession,
    id,
    projectId: env.project.id,
    role: "agent",
    worktreePath,
  };
  env.repo.create(
    { ...session, cwd: worktreePath, branch: null, pr: null, issue: null, status: "idle" },
    { workspaceMode: "worktree", workspaceFallback: null, forced: null, queuedBehind: [] },
  );
  return env.commitAs(id, `codeden/${id}`, files);
}

async function submitted(files: Record<string, string>, title = "A change"): Promise<number> {
  const { number } = await env.work.changes.submit(env.project, agent(files), { title });
  return number;
}

const row = (number: number) => env.work.rows.pr(env.project.id, number);
const checked = (number: number, state: "success" | "failure") =>
  waitUntil(() => row(number)?.checks.state === state);
const merge = (number: number, by: "factory" | "user" = "factory") =>
  env.work.merges.merge(env.project, number, { sha: null, by });

describe("changes of a project without GitHub", () => {
  it("merge as one commit once their checks pass, and the folder follows", async () => {
    const { number: issue } = env.work.items.create(env.project.id, {
      title: "One",
      body: "",
      labels: [],
    });
    const finishChecks = env.holdChecks();
    const session = agent({ "one.txt": "uno\n" });
    const { number } = await env.work.changes.submit(env.project, session, {
      title: "Say uno",
      issue,
    });
    const before = main();
    await expect(merge(number)).rejects.toThrow("modified");
    expect(main()).toBe(before);
    finishChecks();
    await checked(number, "success");
    const { sha } = await merge(number);
    expect(main()).toBe(sha);
    expect(env.git("rev-parse", "main^")).toBe(before);
    expect(env.git("log", "-1", "--format=%s", "main")).toBe("Say uno");
    expect(file("one.txt")).toBe("uno\n");
    expect(env.git("status", "--porcelain")).toBe("");
    expect(row(number)?.state).toBe("merged");
    expect(env.work.items.get(env.project.id, issue).state).toBe("closed");
  });

  it("are checked merged with the default branch, again when it moves", async () => {
    // Each passes alone; together they are broken.
    const first = await submitted({ "one.txt": "uno\n" });
    const second = await submitted({ "two.txt": "zwei\n" });
    await checked(first, "success");
    await checked(second, "success");
    await merge(first);
    const at = main();
    await expect(merge(second)).rejects.toThrow("modified");
    await checked(second, "failure");
    expect(main()).toBe(at);
    expect(file("two.txt")).toBe("two\n");
  });

  it("never overwrite what the person hasn't committed", async () => {
    const [clashing, other] = [
      await submitted({ "one.txt": "uno\n" }),
      await submitted({ "two.txt": "dos\n" }),
    ];
    await checked(clashing, "success");
    await checked(other, "success");
    writeFileSync(join(env.app, "one.txt"), "mine\n");
    const before = main();
    await expect(merge(clashing)).rejects.toMatchObject({ code: "local_checkout_dirty" });
    expect(main()).toBe(before);
    expect(row(clashing)?.state).toBe("open");
    await merge(other);
    expect([file("one.txt"), file("two.txt")]).toEqual(["mine\n", "dos\n"]);
    expect(env.git("status", "--porcelain")).toBe("M one.txt");
  });

  it("don't merge while they conflict, for anyone", async () => {
    const [first, second] = [
      await submitted({ "one.txt": "uno\n" }),
      await submitted({ "one.txt": "eins\n" }),
    ];
    await checked(first, "success");
    await merge(first);
    await expect(merge(second, "user")).rejects.toThrow("conflicts with main");
    expect(file("one.txt")).toBe("uno\n");
  });

  it("can be undone, leaving what merged since", async () => {
    const [first, second] = [
      await submitted({ "one.txt": "uno\n" }),
      await submitted({ "two.txt": "dos\n" }),
    ];
    await merge(first, "user");
    await merge(second, "user");
    await env.work.merges.undo(env.project, first);
    expect([file("one.txt"), file("two.txt")]).toEqual(["one\n", "dos\n"]);
    await expect(env.work.merges.undo(env.project, first)).rejects.toThrow("undone already");
  });
});

describe("a factory without GitHub", () => {
  /** The scripted agents do their part until nothing is under way. */
  async function run(files: () => Record<string, string>, done: () => boolean) {
    for (let n = 0; n < 40 && !done(); n++) {
      await tick();
      const [item] = env.factory.data.items(env.project.id);
      const builder = item?.builderSessionId && env.repo.get(item.builderSessionId);
      if (item?.stage === "building" && builder && builder.status === "running") {
        const session = env.commitAs(builder.id, `codeden/item-${item.issue?.number}`, files());
        const body = "## Test results\nAll passed";
        await env.work.changes.submit(env.project, session, { title: item.title, body });
        await env.setStatus(builder.id, "idle");
      }
      const reviewer = item?.reviewerSessionId && env.repo.get(item.reviewerSessionId);
      if (
        item?.stage === "verifying" &&
        reviewer &&
        !item.review &&
        reviewer.status === "running"
      ) {
        await env.factory.submitReview(reviewer, ReviewVerdict.parse(APPROVE));
        await env.setStatus(reviewer.id, "idle");
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  const docsItem = () => {
    env.model = async () =>
      JSON.stringify({ type: "docs", confidence: "high", rationale: "Only text changes" });
    return env.work.items.create(env.project.id, {
      title: "Document it",
      body: "Please",
      labels: [],
    });
  };
  const item = () => env.factory.data.items(env.project.id)[0];

  it("takes a work item to a merged change, sending failed checks back with their output", async () => {
    await enable();
    const { number } = docsItem();
    const attempts = [{ "guide.md": "BROKEN\n" }, { "guide.md": "A guide\n" }];
    await run(
      () => attempts.shift() ?? {},
      () => item()?.stage === "merged",
    );
    expect(item()).toMatchObject({ stage: "merged", issue: { number }, attempts: 1 });
    expect(file("guide.md")).toBe("A guide\n");
    expect(env.messages.some((m) => m.text.includes("What the failed checks printed"))).toBe(true);
    expect(env.starts[0]?.input?.text).not.toContain("origin/");
    expect(env.work.items.get(env.project.id, number).state).toBe("closed");
  });

  it("moves to GitHub once its work in progress is merged, with its open items", async () => {
    await enable();
    const { number } = docsItem();
    await tick();
    await tick();
    expect(item()?.stage).toBe("building");
    const later = env.work.items.create(env.project.id, {
      title: "Next",
      body: `After #${number}`,
      labels: ["x"],
    });
    const last = env.work.items.create(env.project.id, { title: "Last", body: "", labels: [] });
    expect([number, later.number, last.number]).toEqual([1, 2, 3]);
    const hold = { issueNumber: later.number, reason: "Not yet" };
    await env.factory.hold(env.project.id, hold, "user");
    const askedFor = { sessionId: "pm", itemId: "message" };
    const request = { projectId: env.project.id, issueNumber: later.number, askedFor };
    env.store.append([
      { type: "factory.request.recorded", sessionId: null, payload: { request } },
    ] as NewEvent[]);
    const origin = join(env.dir, "origin.git");
    env.git("init", "--quiet", "--bare", origin);
    env.git("remote", "add", "origin", origin);
    env.git("push", "--quiet", "origin", "main");
    const pendingGithub = { owner: "ada", repo: "app", remoteUrl: origin, defaultBranch: "main" };
    env.project = env.updateProject({ pendingGithub } as Partial<Project>);
    const project = () => env.factory.ctx.projects.get(env.project.id);

    await run(
      () => ({ "guide.md": "A guide\n" }),
      () => item()?.stage === "merged",
    );
    await tick();
    // The merge is not on GitHub yet, and pushing it is the person's to do.
    expect(project().kind).toBe("local");
    expect(env.there).toEqual([]);
    const asked = () => env.inbox.find(`inbox:factory-moving:${env.project.id}`);
    expect(asked()).toMatchObject({ status: "open" });
    env.git("push", "--quiet", "origin", "main");
    // Asked twice at once, and a setting changed meanwhile: one move, which keeps the change.
    const again = env.factory.ctx.move?.finish(project());
    env.updateProject({ name: "Renamed" });
    await Promise.all([again, tick()]);
    await tick();
    expect(project().name).toBe("Renamed");
    expect(asked()).toMatchObject({ status: "resolved" });
    expect(project()).toMatchObject({ kind: "github", github: { repo: "app" } });
    expect(env.there).toMatchObject([
      { title: "Next", body: `After item ${number}`, labels: ["x", "factory:hold"] },
      { title: "Last" },
    ]);
    expect(env.work.store.askedFor(env.project.id, 3)).toMatchObject(askedFor);
    // Held there as it was here, before GitHub's issues are read.
    expect(env.factory.data.loop(env.project.id)?.holds).toMatchObject([
      { issueNumber: 3, reason: "Not yet" },
    ]);
    // Its own numbers are free again for GitHub's, whose issues are known at once.
    expect(env.work.rows.issue(env.project.id, later.number)).toBeUndefined();
    expect(env.work.rows.issue(env.project.id, 3)).toMatchObject({ title: "Next", author: "ada" });
    expect(env.work.rows.pr(env.project.id, last.number + 1)).toBeUndefined();
    expect(env.factory.data.items(env.project.id)).toMatchObject([{ issue: null, pr: null }]);
  });

  it("moves to the branch GitHub works on, or in an empty repository to its own", async () => {
    const at = { owner: "ada", repo: "app", remoteUrl: "https://github.com/ada/app.git" };
    const project = (repo: string) =>
      ({ ...env.project, pendingGithub: { ...at, repo, defaultBranch: "idea" } }) as Project;
    const push = async (repo: string) =>
      (await env.factory.ctx.move?.status(project(repo)))?.blockedBy;
    env.branches = { app: "trunk", empty: null };
    expect(await push("app")).toContain("git push origin main:trunk");
    expect(await push("empty")).toMatch(/git push origin main$/);
    expect(await push("unknown")).toContain("open ada/unknown on GitHub");
  });
});
