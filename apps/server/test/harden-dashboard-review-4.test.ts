import {
  FactoryLimits,
  type GithubPr,
  hasUnusualPathCharacter,
  visibleUnusualPath,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QUARANTINE_DOES_NOT_APPLY } from "../src/harden/dashboard/facts";
import { ACTIONS_BOT_LOGIN, syncRuleStatus } from "../src/harden/dashboard/services-deps";
import { UNUSUAL_PATH_WHY } from "../src/harden/unusual-paths";
import { protectedHits } from "../src/services/factory/policy";
import { createDashboardEnv, type DashboardEnv, pr, withFiles } from "./support/dashboard-env";

/**
 * The fourth independent review's server follow-ups: the sync rule's check keys on GitHub's own
 * answer and fails closed (L3), GitHub's file count stays known for a head, and the wider set of
 * look-alike characters in file names.
 */
let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const itemOf = async (n: number) =>
  (await env.service.rollup()).items.find((i) => i.pr?.number === n);
const kinds = async (n: number) => (await itemOf(n))?.actions.map((a) => a.kind) ?? [];
const MISSING = /the sync rule hasn't reported on it yet/;

const withQuarantineCheck = (): GithubPr["checks"] => ({
  state: "success",
  total: 2,
  passed: 2,
  failed: 0,
  pending: 0,
  checks: [
    { name: "test", status: "completed", conclusion: "success", url: null },
    { name: "Sync quarantine", status: "completed", conclusion: "success", url: null },
  ],
});

describe("L3: the sync rule's check keys on GitHub's answer and fails closed", () => {
  beforeEach(() => {
    env.hardenedForks.add("p1");
  });

  it("takes the working branch from the repository, not from the project's own field", async () => {
    // An agent can change `Project.defaultBranch`; the check doesn't read it.
    env.projects = env.projects.map((p) => ({ ...p, defaultBranch: "elsewhere" }));
    env.defaultBranch = "main";
    env.prs.set("p1", [pr("p1", 1)]);
    await withFiles(env, "p1", 1);
    expect(await kinds(1)).not.toContain("merge");
    expect((await itemOf(1))?.note).toMatch(MISSING);
    // Into a branch that isn't the repository's default, the rule doesn't report: offered.
    env.prs.set("p1", [pr("p1", 2, { baseBranch: "elsewhere" })]);
    await withFiles(env, "p1", 2);
    expect(await kinds(2)).toContain("merge");
  });

  it("blocks every pull request without the status when the default branch can't be read", async () => {
    env.defaultBranch = undefined;
    env.prs.set("p1", [pr("p1", 3, { baseBranch: "release" })]);
    await withFiles(env, "p1", 3);
    expect(await kinds(3)).not.toContain("merge");
    expect((await itemOf(3))?.note).toMatch(MISSING);
  });

  it("treats a project it can't tell about as a hardened fork", async () => {
    env.hardenedForks.clear();
    env.hardenedForkThrows = true;
    env.prs.set("p1", [pr("p1", 4)]);
    await withFiles(env, "p1", 4);
    expect(await kinds(4)).not.toContain("merge");
    expect((await itemOf(4))?.note).toMatch(MISSING);
  });

  it("doesn't believe a status with the rule's words that someone else posted", async () => {
    env.prs.set("p1", [pr("p1", 5, { checks: withQuarantineCheck() })]);
    // What the read keeps: no status of the rule's own, and one by someone else.
    env.quarantine.set("p1:5", null);
    env.quarantineForeign.add("p1:5");
    await withFiles(env, "p1", 5);
    expect(await kinds(5)).not.toContain("merge");
    expect((await itemOf(5))?.note).toMatch(MISSING);
  });

  it("reads only the GitHub Actions app's status as the rule's", () => {
    const words = QUARANTINE_DOES_NOT_APPLY;
    const forged = {
      context: "Sync quarantine",
      description: words,
      creator: { login: "someone" },
    };
    const rule = {
      context: "Sync quarantine",
      description: "Ready: approved",
      creator: { login: ACTIONS_BOT_LOGIN },
    };
    expect(syncRuleStatus([forged])).toEqual({ text: null, foreign: true });
    // Newest first: the forged one is newer, the rule's own is still the one read.
    expect(syncRuleStatus([forged, rule])).toEqual({ text: "Ready: approved", foreign: true });
    expect(syncRuleStatus([{ ...rule, description: words }])).toEqual({
      text: words,
      foreign: false,
    });
    expect(syncRuleStatus([{ context: "test", description: words, creator: null }])).toEqual({
      text: null,
      foreign: false,
    });
  });
});

describe("GitHub's file count stays known for a head", () => {
  it("a later read without the count keeps the mismatch check on", async () => {
    env.prs.set("p1", [pr("p1", 6)]);
    env.reportedFiles.set("p1:6", 3);
    // The labels fail the first time, so the head is read again.
    env.labels.set("p1:6", null);
    await withFiles(env, "p1", 6);
    expect((await itemOf(6))?.note).toMatch(/GitHub lists 3 changed files but 2 were read/);
    env.reportedFiles.delete("p1:6");
    env.labels.set("p1:6", []);
    env.now = new Date(env.now.getTime() + 60_000);
    await env.service.rollup();
    await env.service.assessor.drain();
    expect(env.calls.filter((c) => c.name === "prFiles")).toHaveLength(2);
    const item = await itemOf(6);
    expect(item?.actions.map((a) => a.kind)).not.toContain("merge");
    expect(item?.note).toMatch(/GitHub lists 3 changed files but 2 were read/);
  });
});

describe("the wider set of look-alike characters in file names", () => {
  const lookAlikes = [
    "src/a\uD800b.ts", // a lone surrogate
    "src/ab.ts", // private use
    "src/a͸b.ts", // unassigned
    "src/a b.ts", // no-break space
    "src/a b.ts", // thin space
    "src/a　b.ts", // ideographic space
  ];

  it("flags each, shows it visibly, and leaves ordinary names alone", () => {
    for (const name of lookAlikes) {
      expect(hasUnusualPathCharacter(name), JSON.stringify(name)).toBe(true);
      expect(visibleUnusualPath(name)).toMatch(/⟨U\+[0-9A-F]{4}⟩/);
    }
    for (const name of ["src/my file.ts", "docs/café.md", "src/日本.ts", "src/emoji-🎉.ts"]) {
      expect(hasUnusualPathCharacter(name), name).toBe(false);
      expect(visibleUnusualPath(name)).toBe(name);
    }
  });

  it("blocks Merge from here and counts as protected, in the factory too", async () => {
    for (const [i, name] of lookAlikes.entries()) {
      const n = 20 + i;
      env.prs.set("p1", [pr("p1", n)]);
      await withFiles(env, "p1", n, [name, "src/a.test.ts"]);
      const item = await itemOf(n);
      expect(
        item?.actions.map((a) => a.kind),
        JSON.stringify(name),
      ).not.toContain("merge");
      expect(item?.note).toMatch(/a changed file's name has unusual characters/);
    }
    const hits = protectedHits({
      files: lookAlikes,
      text: "",
      limits: FactoryLimits.parse({ protectedPaths: [] }),
      areas: { globs: [], topics: [] },
    });
    expect(hits.paths.map((p) => p.why)).toEqual(lookAlikes.map(() => UNUSUAL_PATH_WHY));
  });
});
