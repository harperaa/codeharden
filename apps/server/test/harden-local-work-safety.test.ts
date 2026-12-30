import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LocalChange, ReviewVerdict, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenConfigAt, hardenShownChecks } from "../src/harden/local-work";
import { runTool } from "../src/services/exec";
import { LocalFactoryPort } from "../src/services/local-work/factory-port";
import { sampleSession } from "./helpers";
import { APPROVE, factorySteps } from "./support/factory-steps";
import { waitUntil } from "./support/harness";
import { CHECK, createLocalEnv, type LocalEnv } from "./support/local-env";

/**
 * CodeHarden's part of local work (docs/harden/UPSTREAM-DEVIATIONS.md, row 46): each file is shown
 * with its own patch, a local merge keeps files git ignores, and checks come from the project's
 * base branch. Real git in temporary repositories.
 */

let env: LocalEnv;
beforeEach(() => {
  env = createLocalEnv();
});
afterEach(() => env.close());

const { enable, tick } = factorySteps(() => env);
const inApp = (name: string) => join(env.app, name);
const file = (name: string) => readFileSync(inApp(name), "utf8");
const main = () => env.git("rev-parse", "main");
const row = (number: number) => env.work.rows.pr(env.project.id, number);
const checks = (number: number) => row(number)?.checks.state;
const checked = (number: number, state: "success" | "failure") =>
  waitUntil(() => checks(number) === state);
const read = (number: number) => env.work.changes.read(env.project, number);
const merge = (number: number, by: "factory" | "user" = "factory") =>
  env.work.merges.merge(env.project, number, { sha: null, by });

let made = 0;
function agent(files: Record<string, string>): Session {
  const id = `safe-${++made}`;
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

const submit = async (session: Session) =>
  (await env.work.changes.submit(env.project, session, { title: "A change" })).number;
const submitted = (files: Record<string, string>) => submit(agent(files));
/** New commits on a session's branch, submitted to the change it has open. */
const again = (session: Session, files: Record<string, string>) =>
  submit(env.commitAs(session.id, session.branch ?? "", files));

/** Commit in the project's own folder, on the branch it has checked out. */
function commitHere(files: Record<string, string>, ...removed: string[]): void {
  for (const [name, text] of Object.entries(files)) writeFileSync(inApp(name), text);
  for (const name of removed) rmSync(inApp(name));
  env.git("add", "--all");
  env.git("commit", "--quiet", "-m", "By hand");
}

const ENDS = ["\r", "\u2028", "\u2029"];
const HEADERS = ENDS.map(
  (end) => `a${end}diff --git a/x b/x${end}@@ -1 +1 @@ x${end}--- a/x${end}+++ b/x`,
).join("\n");

describe("the diff of a local change", () => {
  it("shows every file with its own patch", async () => {
    const number = await submitted({
      "a.txt": `${HEADERS}\n`,
      "b.txt": "bee\n",
      "one.txt": "uno\n",
      "z.txt": "zed\n",
    });
    const { files, changedFiles } = await env.work.changes.diff(env.project, number);
    expect(changedFiles).toBe(4);
    expect(files.map((f) => f.path)).toEqual(["a.txt", "b.txt", "one.txt", "z.txt"]);
    const [a, b, one, z] = files.map((f) => f.patch ?? "");
    for (const line of HEADERS.split("\n")) expect(a).toContain(`+${line}\n`);
    expect(b).toMatch(/^\+\+\+ b\/b\.txt\n@@ .*\n\+bee\n$/m);
    expect(one).toMatch(/\n-one\n\+uno\n$/);
    expect(z).toMatch(/\n\+zed\n$/);
  });

  it("lists a file that became a link, and keeps the others' patches", async () => {
    const session = agent({ "two.txt": "dos\n" });
    const link = join(session.worktreePath ?? "", "one.txt");
    rmSync(link);
    symlinkSync("two.txt", link);
    const number = await again(session, {});
    const { files } = await env.work.changes.diff(env.project, number);
    expect(files.map((f) => f.path)).toEqual(["one.txt", "two.txt"]);
    expect(files[0]?.patch).toBeNull();
    expect(files[1]?.patch).toMatch(/\n-two\n\+dos\n$/);
  });

  it("lists a submodule that moved, whatever the project says about it", async () => {
    const at = (commit: string) => ["--add", "--cacheinfo", `160000,${commit},sub`];
    mkdirSync(inApp("sub"));
    const modules = '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n';
    env.git("update-index", ...at("1".repeat(40)));
    commitHere({ ".gitmodules": modules });
    const session = agent({ "two.txt": "dos\n" });
    const number = await submit(session);
    const before = (await read(number)).diffKey;
    const moved = await runTool("git", ["update-index", ...at("2".repeat(40))], {
      cwd: session.worktreePath ?? "",
    });
    expect(moved.code).toBe(0);
    await again(session, { "two.txt": "deux\n" });
    const { files } = await env.work.changes.diff(env.project, number);
    expect(files.map((f) => f.path)).toEqual(["sub", "two.txt"]);
    expect(files[0]?.patch).toContain(`+Subproject commit ${"2".repeat(40)}\n`);
    await again(session, { "two.txt": "dos\n" });
    expect((await read(number)).diffKey).not.toBe(before);
  });
});

describe("the fingerprint of a local change", () => {
  it("changes with any file's contents or mode, and not with the base branch", async () => {
    const session = agent({ "a.txt": `${HEADERS}\n`, "b.txt": "bee\n" });
    const number = await submit(session);
    const keys = [(await read(number)).diffKey];
    commitHere({ "two.txt": "dos\n" });
    expect((await read(number)).diffKey).toBe(keys[0]);
    for (const end of ENDS) {
      await again(session, { "a.txt": `${HEADERS}${end}@@ -1 +1 @@ ${end.charCodeAt(0)}\n` });
      keys.push((await read(number)).diffKey);
    }
    await again(session, { "b.txt": "bees\n" });
    keys.push((await read(number)).diffKey);
    const run = await runTool("git", ["update-index", "--chmod=+x", "b.txt"], {
      cwd: session.worktreePath ?? "",
    });
    expect(run.code).toBe(0);
    const mode = await runTool("git", ["commit", "--quiet", "-m", "Mode"], {
      cwd: session.worktreePath ?? "",
    });
    expect(mode.code).toBe(0);
    await submit(env.repo.get(session.id));
    keys.push((await read(number)).diffKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("a local merge", () => {
  const dirty = { code: "local_checkout_dirty", message: expect.stringContaining("notes.log") };

  it("keeps files git ignores, and so does its undo", async () => {
    commitHere({ ".gitignore": "*.log\n" });
    writeFileSync(inApp("notes.log"), "mine\n");
    writeFileSync(inApp("other.log"), "mine too\n");
    const session = agent({ "one.txt": "uno\n" });
    writeFileSync(join(session.worktreePath ?? "", "notes.log"), "theirs\n");
    const added = await runTool("git", ["add", "--force", "notes.log"], {
      cwd: session.worktreePath ?? "",
    });
    expect(added.code).toBe(0);
    const number = await again(session, { "two.txt": "dos\n" });
    await checked(number, "success");
    const before = main();
    await expect(merge(number)).rejects.toMatchObject(dirty);
    await expect(merge(number, "user")).rejects.toMatchObject(dirty);
    expect([main(), row(number)?.state]).toEqual([before, "open"]);
    expect([file("notes.log"), file("one.txt")]).toEqual(["mine\n", "one\n"]);

    // Out of the way, it merges; the undo takes back what merged and nothing else.
    rmSync(inApp("notes.log"));
    await merge(number);
    expect(file("notes.log")).toBe("theirs\n");
    await env.work.merges.undo(env.project, number);
    expect(existsSync(inApp("notes.log"))).toBe(false);
    expect([file("other.log"), file("one.txt")]).toEqual(["mine too\n", "one\n"]);
  });

  it("keeps a folder git ignores, and names it", async () => {
    commitHere({ ".gitignore": "notes.log/\n" });
    mkdirSync(inApp("notes.log"));
    writeFileSync(inApp("notes.log/mine.txt"), "mine\n");
    const number = await submitted({ "notes.log": "theirs\n" });
    await expect(merge(number, "user")).rejects.toMatchObject(dirty);
    expect(file("notes.log/mine.txt")).toBe("mine\n");
  });

  it("isn't undone over a file git ignores", async () => {
    writeFileSync(inApp("notes.log"), "tracked\n");
    commitHere({ ".gitignore": "*.txt.bak\n" });
    const session = agent({ ".gitignore": "*.log\n" });
    rmSync(join(session.worktreePath ?? "", "notes.log"));
    const number = await again(session, { "one.txt": "uno\n" });
    await merge(number, "user");
    expect(existsSync(inApp("notes.log"))).toBe(false);
    writeFileSync(inApp("notes.log"), "mine\n");
    const at = main();
    await expect(env.work.merges.undo(env.project, number)).rejects.toMatchObject(dirty);
    expect([main(), file("notes.log")]).toEqual([at, "mine\n"]);
  });
});

describe("the checks of a local change", () => {
  /** The project's folder on a branch that has no `.codeden/project.json`. */
  function leaveMain(): void {
    env.git("switch", "--quiet", "-c", "bare");
    commitHere({}, ".codeden/project.json");
  }

  it("come from the base branch, whatever the project's folder has checked out", async () => {
    const number = await submitted({ "one.txt": "BROKEN\n" });
    await checked(number, "failure");
    leaveMain();
    const { pr, details } = await read(number);
    expect(pr.checks.state).toBe("failure");
    expect(details.local?.failures).toMatchObject([{ command: CHECK }]);
    await expect(merge(number)).rejects.toThrow("modified");
    const next = await submitted({ "two.txt": "BROKEN\n" });
    await checked(next, "failure");
    expect(await hardenShownChecks(runTool, env.project)).toEqual([CHECK]);
  });

  it("stay failed at a head once the base branch has none, until new commits", async () => {
    const session = agent({ "one.txt": "BROKEN\n" });
    const number = await submit(session);
    await checked(number, "failure");
    commitHere({}, ".codeden/project.json");
    expect((await read(number)).pr.checks.state).toBe("failure");
    await expect(merge(number)).rejects.toThrow("modified");
    // The same head, submitted again.
    await submit(env.repo.get(session.id));
    const { pr, details } = await read(number);
    expect(pr.checks.state).toBe("failure");
    expect(details.local?.failures).toHaveLength(1);
    const change = env.work.store.change(env.project.id, number);
    expect(change?.hardenChecked?.trees).toHaveLength(1);
    expect(LocalChange.parse(change)).toEqual(change);
    await again(session, { "one.txt": "uno\n" });
    expect((await read(number)).pr.checks.state).toBe("none");
  });

  it("stay failed while the change conflicts", async () => {
    const number = await submitted({ "one.txt": "BROKEN\n" });
    await checked(number, "failure");
    commitHere({ "one.txt": "eins\n" });
    const { pr } = await read(number);
    expect([pr.mergeable, pr.checks.state]).toEqual(["conflicting", "failure"]);
  });

  it("pass at the same head after a new run that passes", async () => {
    // Together with what the base branch has they fail; once that is fixed, they pass.
    commitHere({ "two.txt": "zwei\n" });
    const number = await submitted({ "one.txt": "uno\n" });
    await checked(number, "failure");
    commitHere({ "two.txt": "dos\n" });
    await read(number);
    await checked(number, "success");
    commitHere({}, ".codeden/project.json");
    expect((await read(number)).pr.checks.state).toBe("none");
    await merge(number);
    expect(row(number)?.state).toBe("merged");
  });

  it("run again when the list changes while they run", async () => {
    const list = (...checks: string[]) => ({ ".codeden/project.json": JSON.stringify({ checks }) });
    commitHere(list("git --version", CHECK));
    const finishFirst = env.holdChecks();
    const number = await submitted({ ...list("git --version"), "one.txt": "BROKEN\n" });
    await waitUntil(() => env.checked.length === 1);
    const finishSecond = env.holdChecks();
    finishFirst();
    await waitUntil(() => env.checked.length === 2);
    // The base branch gets the same list, so the merged files stay the same.
    commitHere(list("git --version"));
    await expect(merge(number)).rejects.toThrow("modified");
    expect(checks(number)).toBe("pending");
    finishSecond();
    await checked(number, "success");
    expect(env.checked).toEqual(["git --version", CHECK, "git --version"]);
  });

  it("hold up the factory while their list can't be used, and not a person", async () => {
    const number = await submitted({ "one.txt": "uno\n" });
    await checked(number, "success");
    commitHere({ ".codeden/project.json": "{ checks: [" });
    const names = expect.stringContaining(".codeden/project.json");
    const waits = { code: "local_checks_failed", message: names };
    const port = new LocalFactoryPort(env.work, async () => {});
    await expect(port.prDetails(env.project.id, number)).rejects.toMatchObject(waits);
    const before = main();
    await expect(merge(number)).rejects.toMatchObject(waits);
    expect(main()).toBe(before);
    await merge(number, "user");
    expect(row(number)?.state).toBe("merged");
  });

  it("hold up the factory while their list has a misspelled name, and not a person", async () => {
    const number = await submitted({ "one.txt": "uno\n" });
    await checked(number, "success");
    commitHere({ ".codeden/project.json": JSON.stringify({ check: [CHECK] }) });
    await expect(merge(number)).rejects.toMatchObject({
      code: "local_checks_failed",
      message: expect.stringMatching(/\.codeden\/project\.json.*did you mean `checks`/),
    });
    await merge(number, "user");
    expect(row(number)?.state).toBe("merged");
    // Another unknown name beside a list that works changes nothing.
    commitHere({ ".codeden/project.json": JSON.stringify({ checks: [CHECK], note: "x" }) });
    expect((await hardenConfigAt(runTool, env.app, "main")).problem).toBeNull();
  });

  it("are read from an ordinary file, or a link to one in the project", async () => {
    rmSync(inApp(".codeden/project.json"));
    symlinkSync("../../elsewhere.json", inApp(".codeden/project.json"));
    commitHere({});
    expect(await hardenConfigAt(runTool, env.app, "main")).toMatchObject({
      config: null,
      problem: expect.stringContaining("isn't an ordinary file"),
    });
    // A link to a file of the project is followed, as it is in the folder.
    rmSync(inApp(".codeden/project.json"));
    mkdirSync(inApp("config"));
    symlinkSync("../config/project.json", inApp(".codeden/project.json"));
    commitHere({ "config/project.json": JSON.stringify({ checks: ["true"] }) });
    expect((await hardenConfigAt(runTool, env.app, "main")).config?.checks).toEqual(["true"]);
  });
});

describe("the reviewer of a local change", () => {
  it("is asked to compare it with the project's own base branch, also with an older remote", async () => {
    const remote = join(env.dir, "remote.git");
    env.git("init", "--quiet", "--bare", remote);
    env.git("remote", "add", "origin", remote);
    env.git("push", "--quiet", "origin", "main");
    const remoteMain = () => env.git("rev-parse", "refs/remotes/origin/main");
    const pushed = remoteMain();
    const first = await submitted({ "one.txt": "uno\n" });
    await checked(first, "success");
    await merge(first, "user");
    expect(main()).not.toBe(pushed);

    await enable();
    env.model = async () =>
      JSON.stringify({ type: "docs", confidence: "high", rationale: "Only text changes" });
    env.work.items.create(env.project.id, { title: "Add a tool", body: "Please", labels: [] });
    const item = () => env.factory.data.items(env.project.id)[0];
    for (let n = 0; n < 20 && !item()?.reviewerSessionId; n++) {
      await tick();
      const builder = item()?.stage === "building" && item()?.builderSessionId;
      if (!builder || env.repo.get(builder).branch === "codeden/second") continue;
      const session = env.commitAs(builder, "codeden/second", { "tool.mjs": "// A tool\n" });
      const body = "## Test results\nAll passed";
      await env.work.changes.submit(env.project, session, { title: "Add a tool", body });
      await env.setStatus(builder, "idle");
    }
    const brief =
      env.starts.find((s) => s.workKey?.startsWith("factory:review:"))?.input?.text ?? "";
    const [, range] = /`git diff (\S+)`/.exec(brief) ?? [];
    expect(range).toBe("main...HEAD");
    const compared = range?.replace("HEAD", "codeden/second") ?? "";
    expect(env.git("diff", "--name-only", compared)).toBe("tool.mjs");
    expect(remoteMain()).toBe(pushed);
  });
});

describe("an approved local change", () => {
  it("goes back to review when it changes", async () => {
    await enable();
    env.model = async () =>
      JSON.stringify({ type: "docs", confidence: "high", rationale: "Only text changes" });
    env.work.items.create(env.project.id, { title: "Document it", body: "Please", labels: [] });
    const item = () => env.factory.data.items(env.project.id)[0];
    const finishChecks = env.holdChecks();
    const body = "## Test results\nAll passed";
    const push = async (id: string, text: string) => {
      // Code, so an agent reviews it.
      const session = env.commitAs(id, "codeden/item", { "tool.mjs": text });
      await env.work.changes.submit(env.project, session, { title: "Document it", body });
    };
    const approve = { ...APPROVE, tests: { adequate: true, notNeeded: true } };
    let builder: string | null = null;
    for (let n = 0; n < 20 && !item()?.review; n++) {
      await tick();
      const now = item();
      if (now?.stage === "building" && now.builderSessionId && !builder) {
        builder = now.builderSessionId;
        await push(builder, `// A tool\r@@ -1 +1 @@ first\n`);
        await env.setStatus(builder, "idle");
      }
      const reviewer = now?.reviewerSessionId && env.repo.get(now.reviewerSessionId);
      if (now?.stage === "verifying" && reviewer && reviewer.status === "running") {
        await env.factory.submitReview(reviewer, ReviewVerdict.parse(approve));
        await env.setStatus(reviewer.id, "idle");
      }
    }
    expect(item()?.review?.verdict).toBe("approve");
    const reviewState = () => item()?.checks.find((c) => c.name === "review")?.state;
    await tick();
    expect([item()?.stage, reviewState()]).toEqual(["verifying", "pass"]);
    await push(builder ?? "", `// A tool\r@@ -1 +1 @@ second\n`);
    await tick();
    expect([item()?.stage, reviewState()]).toEqual(["verifying", "pending"]);
    finishChecks();
  });
});
