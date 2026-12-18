import type { FactoryItem } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isSafeBranch,
  type ReviewBase,
  resolveReviewBase,
  reviewBaseLine,
} from "../src/harden/review-base";
import {
  deltaReviewerBrief,
  outsideReviewerBrief,
  reviewerBrief,
} from "../src/harden/verification/prompts";
import type { Exec, ExecResult } from "../src/services/exec";
import { reviewerPrompt } from "../src/services/factory/prompts";
import { recheckPrompt } from "../src/services/factory/prompts-integration";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * #230: a reviewer compares exact commits, fetched fresh before it starts, never a base branch
 * by name (a local `origin/<base>` can be weeks old, and the diff then shows every change merged
 * since). A failed fetch never blocks the review.
 */

const HEAD = "a".repeat(40);
const BASE_TIP = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);
const STALE_TIP = "d".repeat(40);

const ok = (stdout = ""): ExecResult => ({
  code: 0,
  stdout,
  stderr: "",
  notFound: false,
  timedOut: false,
  path: "/usr/bin/git",
});
const fail = (stderr: string): ExecResult => ({ ...ok(), code: 128, stderr });

/** A scripted git: `answer` gets the arguments after the safety options. */
function scriptedGit(answer: (args: string[]) => ExecResult) {
  const calls: Array<{ args: string[]; cwd: string | undefined }> = [];
  const exec: Exec = async (command, args, opts) => {
    expect(command).toBe("git");
    const rest = args.slice(args.indexOf("protocol.ext.allow=never") + 1);
    calls.push({ args: rest, cwd: opts?.cwd });
    return answer(rest);
  };
  return { exec, calls };
}

/** A repository where the base's remote ref is `tip` and every commit named is present. */
function repo(tip: string, opts: { fetch?: ExecResult } = {}) {
  return scriptedGit((args) => {
    if (args[0] === "fetch") return opts.fetch ?? ok();
    if (args[0] === "rev-parse") {
      const ref = (args.at(-1) ?? "").replace(/\^\{commit\}$/, "");
      if (ref === "refs/remotes/origin/main") return ok(`${tip}\n`);
      if (/^[0-9a-f]{40}$/.test(ref)) return ok(`${ref}\n`);
      if (ref === "HEAD") return ok(`${HEAD}\n`);
      return fail("unknown revision");
    }
    if (args[0] === "merge-base") return ok(`${MERGE_BASE}\n`);
    return fail("unexpected");
  });
}

describe("resolveReviewBase", () => {
  it("fetches the base and the head into the repository, then names the merge base", async () => {
    const git = repo(BASE_TIP);
    const base = await resolveReviewBase(git.exec, {
      cwd: "/repo",
      baseBranch: "main",
      headBranch: "feature/x",
      head: HEAD,
    });
    expect(base).toEqual({
      baseBranch: "main",
      baseSha: BASE_TIP,
      headSha: HEAD,
      mergeBase: MERGE_BASE,
      fresh: true,
    });
    const fetch = git.calls.find((c) => c.args[0] === "fetch");
    expect(fetch?.cwd).toBe("/repo");
    expect(fetch?.args).toContain("+refs/heads/main:refs/remotes/origin/main");
    expect(fetch?.args).toContain("+refs/heads/feature/x:refs/remotes/origin/feature/x");
    expect(git.calls.find((c) => c.args[0] === "merge-base")?.args).toEqual([
      "merge-base",
      HEAD,
      BASE_TIP,
    ]);
  });

  it("falls back to this computer's copy when the fetch fails, and logs it", async () => {
    const git = repo(STALE_TIP, { fetch: fail("fatal: could not read from remote") });
    const logs: string[] = [];
    const base = await resolveReviewBase(
      git.exec,
      { cwd: "/repo", baseBranch: "origin/main", head: HEAD },
      (m) => logs.push(m),
    );
    expect(base).toMatchObject({ baseSha: STALE_TIP, mergeBase: MERGE_BASE, fresh: false });
    expect(logs.join("\n")).toMatch(/fetch failed .*could not read from remote/);
    expect(reviewBaseLine(base as ReviewBase)).toMatch(/fetching it failed/);
  });

  it("never throws: git that can't run, or no merge base, gives null", async () => {
    const thrown: Exec = async () => {
      throw new Error("spawn git ENOENT");
    };
    const logs: string[] = [];
    expect(
      await resolveReviewBase(thrown, { cwd: "/gone", baseBranch: "main", head: HEAD }, (m) =>
        logs.push(m),
      ),
    ).toBeNull();
    expect(logs.join("\n")).toMatch(/ENOENT/);

    const noBase = scriptedGit((args) =>
      args[0] === "merge-base" ? fail("") : args[0] === "fetch" ? ok() : ok(`${BASE_TIP}\n`),
    );
    expect(
      await resolveReviewBase(noBase.exec, { cwd: "/repo", baseBranch: "main", head: HEAD }),
    ).toBeNull();
  });

  it("refuses branch names that could be read as options or odd refspecs", async () => {
    for (const bad of ["-upload-pack=x", "a..b", "a b", "x.lock", "a/.b", "", "@{-1}", "a:b"]) {
      expect(isSafeBranch(bad)).toBe(false);
    }
    expect(isSafeBranch("release/2026.12")).toBe(true);
    const git = repo(BASE_TIP);
    expect(
      await resolveReviewBase(git.exec, { cwd: "/repo", baseBranch: "--all", head: HEAD }),
    ).toBeNull();
    expect(git.calls).toEqual([]);
  });
});

const BASE: ReviewBase = {
  baseBranch: "main",
  baseSha: BASE_TIP,
  headSha: HEAD,
  mergeBase: MERGE_BASE,
  fresh: true,
};
const PR = {
  number: 7,
  title: "Add a thing",
  body: "Adds a thing.",
  headBranch: "feature/x",
  headSha: HEAD,
  baseBranch: "main",
};
const DIFF = `git diff ${MERGE_BASE}...${HEAD}`;

/** A prompt asks to diff by exact commits, never against the base branch by name. */
function expectShas(text: string) {
  expect(text).toContain(DIFF);
  expect(text).not.toMatch(/compare it with `origin\/main`/i);
  expect(text).not.toMatch(/git diff (origin\/)?main\.\.\./);
  expect(text).not.toMatch(/diff against `origin\/main` and/);
}

describe("review prompts name commits (#230)", () => {
  it("verification briefs: whole, delta and outside", () => {
    const whole = reviewerBrief(PR, BASE);
    expectShas(whole);
    expect(whole).toContain(BASE_TIP);
    expectShas(
      deltaReviewerBrief(
        PR,
        { headSha: "e".repeat(40), verdict: { ...APPROVE, lessons: [] }, findings: [] },
        BASE,
      ),
    );
    expectShas(outsideReviewerBrief(PR, BASE));
    // Without resolved commits the branch wording stays (nothing could be fetched or read).
    expect(reviewerBrief(PR)).toContain("Compare it with `origin/main`.");
  });

  it("the factory's review and re-check prompts", () => {
    const item = {
      id: "item-1",
      title: "Add a thing",
      type: "feature",
      acceptanceCriteria: ["It adds a thing"],
      pr: { number: 7, url: "https://github.com/o/r/pull/7" },
    } as unknown as FactoryItem;
    expectShas(reviewerPrompt(item, "", null, "origin/main", false, undefined, BASE));
    expect(reviewerPrompt(item, "", null, "origin/main", false)).toContain(
      "git diff origin/main...HEAD",
    );
    for (const cause of ["conflicts", "commits"] as const) {
      const text = recheckPrompt(item, "e".repeat(40), HEAD, "main", false, cause, MERGE_BASE);
      expectShas(text);
    }
  });
});

describe("the verification reviewer's start", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
  });
  afterEach(() => env.close());

  it("fetches before the start and briefs the reviewer with exact commits", async () => {
    const asked: unknown[] = [];
    env.ports.reviewBase = async (projectId, pr) => {
      asked.push({ projectId, ...pr });
      return { ...BASE, headSha: pr.headSha };
    };
    env.service.setMode("p1", true);
    await env.service.consider("p1", 7);
    await env.settle();
    expect(asked).toEqual([
      { projectId: "p1", baseBranch: "main", headBranch: "codeden/feature", headSha: SHA_A },
    ]);
    const brief = env.state.started.find((s) => s.kind === "review")?.brief ?? "";
    expect(brief).toContain(`git diff ${MERGE_BASE}...${SHA_A}`);
  });

  it("starts the review all the same when resolving the commits fails", async () => {
    env.ports.reviewBase = async () => {
      throw new Error("git exploded");
    };
    env.service.setMode("p1", true);
    await env.service.consider("p1", 7);
    await env.settle();
    const brief = env.state.started.find((s) => s.kind === "review")?.brief ?? "";
    expect(brief).toContain("Compare it with `origin/main`.");
  });
});
