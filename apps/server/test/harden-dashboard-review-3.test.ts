import { type DashboardActionRequest, FactoryLimits, type GithubPr } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QUARANTINE_DOES_NOT_APPLY } from "../src/harden/dashboard/facts";
import { chooseMergeMethod } from "../src/harden/dashboard/services-deps";
import { UNUSUAL_PATH_WHY } from "../src/harden/unusual-paths";
import { ServiceError } from "../src/services/errors";
import { protectedHits } from "../src/services/factory/policy";
import {
  createDashboardEnv,
  type DashboardEnv,
  factoryView,
  pr,
  withFiles,
} from "./support/dashboard-env";

/**
 * The third independent review's follow-ups, each from its probe: how a merge from here lands
 * (D1), one tick per file (grouped acknowledgement), unusual file names (L1), a pull request the
 * sync rule hasn't reported on (L2), and the nits that change behaviour.
 */
let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const itemOf = async (n: number) =>
  (await env.service.rollup()).items.find((i) => i.pr?.number === n);
const kinds = async (n: number) => (await itemOf(n))?.actions.map((a) => a.kind) ?? [];
const merges = () => env.calls.filter((c) => c.name === "merge");

async function mergeReq(n: number): Promise<DashboardActionRequest> {
  const item = await itemOf(n);
  return {
    itemId: item?.id ?? `pr:p1:${n}`,
    action: "merge",
    head: `${n}`.padEnd(40, "a"),
    seen: item?.pr?.fingerprint,
    acknowledged: item?.mergeAcknowledgements?.map((a) => a.id),
  };
}

async function code(req: DashboardActionRequest): Promise<string> {
  try {
    await env.service.act(req, false);
  } catch (error) {
    if (error instanceof ServiceError) return `${error.status} ${error.code}`;
    throw error;
  }
  return "merged";
}

describe("D1: a merge from here lands the way the repository lands them", () => {
  it("is a merge commit by default, says so, and sends it", async () => {
    env.prs.set("p1", [pr("p1", 1)]);
    await withFiles(env, "p1", 1);
    expect((await itemOf(1))?.pr?.mergeMethod).toBe("merge");
    expect(await code(await mergeReq(1))).toBe("merged");
    expect(merges()[0]?.args[3]).toBe("merge");
  });

  it("uses the method the repository allows when it doesn't allow merge commits", async () => {
    env.mergeMethod = "squash";
    env.prs.set("p1", [pr("p1", 2)]);
    await withFiles(env, "p1", 2);
    expect((await itemOf(2))?.pr?.mergeMethod).toBe("squash");
    expect(await code(await mergeReq(2))).toBe("merged");
    expect(merges()[0]?.args[3]).toBe("squash");
  });

  it("prefers a merge commit among what is allowed", () => {
    expect(chooseMergeMethod({})).toBe("merge");
    expect(chooseMergeMethod({ allow_merge_commit: true, allow_squash_merge: true })).toBe("merge");
    expect(chooseMergeMethod({ allow_merge_commit: false, allow_squash_merge: true })).toBe(
      "squash",
    );
    expect(
      chooseMergeMethod({
        allow_merge_commit: false,
        allow_squash_merge: false,
        allow_rebase_merge: true,
      }),
    ).toBe("rebase");
  });
});

describe("one tick per file, not per rule", () => {
  const paths = [
    ".github/workflows/ci.yml",
    "scripts/harden/release.sh",
    "src/auth/token.ts",
    "src/auth/token.test.ts",
    "src/app.ts",
  ];

  it("lists each protected or sensitive file once, tagged with why, behind one tick", async () => {
    env.prs.set("p1", [pr("p1", 3)]);
    await withFiles(env, "p1", 3, paths);
    const acks = (await itemOf(3))?.mergeAcknowledgements ?? [];
    expect(acks.map((a) => a.id)).toEqual(["protected_files"]);
    const files = acks[0]?.files ?? [];
    expect(files).toEqual([
      { path: ".github/workflows/ci.yml", why: ["protected", "CI and release"] },
      { path: "scripts/harden/release.sh", why: ["protected", "CI and release"] },
      { path: "src/auth/token.ts", why: ["Auth, tokens, secrets"] },
      // A test file in a sensitive area says so.
      { path: "src/auth/token.test.ts", why: ["Auth, tokens, secrets", "test"] },
    ]);
    expect(new Set(files.map((f) => f.path)).size).toBe(files.length);
    expect(acks[0]?.reason).toBe("Changes 4 protected or sensitive files.");
    expect(await code(await mergeReq(3))).toBe("merged");
  });

  it("refuses old ticks when a file's tags change at the same head", async () => {
    env.prs.set("p1", [pr("p1", 3)]);
    await withFiles(env, "p1", 3, paths);
    const seen = await mergeReq(3);
    // The project protects src/auth too: the same file, the same tick, a new tag.
    env.factory.set("p1", factoryView({ protectedPaths: ["src/auth/**"] }));
    const files = (await itemOf(3))?.mergeAcknowledgements?.[0]?.files ?? [];
    expect(files.find((f) => f.path === "src/auth/token.ts")?.why).toEqual([
      "protected",
      "Auth, tokens, secrets",
    ]);
    expect(await code(seen)).toBe("409 state_changed");
    expect(merges()).toEqual([]);
  });

  it("marks a name it had to hide, so two hidden files never look the same unsaid", async () => {
    const secretish = `.github/workflows/ghp_${"A".repeat(36)}.yml`;
    env.prs.set("p1", [pr("p1", 4)]);
    await withFiles(env, "p1", 4, [secretish, "src/a.test.ts"]);
    const file = (await itemOf(4))?.mergeAcknowledgements?.[0]?.files?.[0];
    expect(file?.path).not.toContain("ghp_A");
    expect(file?.hidden).toBe(true);
  });
});

describe("L1: a file name with unusual characters", () => {
  it("blocks Merge from here and counts as protected", async () => {
    for (const [n, name] of [
      [5, ".github/workflows/a\nb.yml"],
      [6, "src/c​i.ts"],
      [7, "src/‮txt.ts"],
    ] as const) {
      env.prs.set("p1", [pr("p1", n)]);
      await withFiles(env, "p1", n, [name, "src/a.test.ts"]);
      const item = await itemOf(n);
      expect(
        item?.actions.map((a) => a.kind),
        JSON.stringify(name),
      ).not.toContain("merge");
      expect(item?.note).toMatch(/a changed file's name has unusual characters/);
      expect(item?.pr?.protectedPaths.length).toBe(1);
    }
    expect(merges()).toEqual([]);
  });

  it("is protected in the factory's own check, whatever its patterns", () => {
    const hits = protectedHits({
      files: [".github/workflows/a\nb.yml", "src/plain.ts"],
      text: "",
      limits: FactoryLimits.parse({ protectedPaths: [".github/workflows/**"] }),
      areas: { globs: [], topics: [] },
    });
    expect(hits.paths).toEqual([
      { path: ".github/workflows/a\nb.yml", globs: [], why: UNUSUAL_PATH_WHY },
    ]);
  });
});

describe("L2: a hardened fork's pull request the sync rule hasn't reported on", () => {
  const quarantineCheck = (conclusion: string): GithubPr["checks"] => ({
    state: "success",
    total: 2,
    passed: 2,
    failed: 0,
    pending: 0,
    checks: [
      { name: "test", status: "completed", conclusion: "success", url: null },
      { name: "Sync quarantine", status: "completed", conclusion, url: null },
    ],
  });

  beforeEach(() => {
    env.syncRuleBranches.set("p1", "main");
  });

  it("blocks Merge until the status is there", async () => {
    env.prs.set("p1", [pr("p1", 8)]);
    await withFiles(env, "p1", 8);
    expect(await kinds(8)).not.toContain("merge");
    expect((await itemOf(8))?.note).toMatch(/the sync rule hasn't reported on it yet/);
    // Into another branch the rule doesn't apply.
    env.prs.set("p1", [pr("p1", 9, { baseBranch: "release" })]);
    await withFiles(env, "p1", 9);
    expect(await kinds(9)).toContain("merge");
  });

  it("offers Merge on the rule's exact words, and treats anything else as a sync", async () => {
    env.prs.set("p1", [
      pr("p1", 10, { checks: quarantineCheck("success") }),
      pr("p1", 11, { checks: quarantineCheck("success") }),
    ]);
    env.quarantine.set("p1:10", QUARANTINE_DOES_NOT_APPLY);
    env.quarantine.set("p1:11", "no new upstream commits: the quarantine does not apply");
    await withFiles(env, "p1", 10);
    await withFiles(env, "p1", 11);
    expect(await kinds(10)).toContain("merge");
    expect((await itemOf(11))?.kind).toBe("sync_pull_request");
  });
});

describe("the nits that change behaviour", () => {
  it("blocks when GitHub counts more changed files than were read", async () => {
    env.prs.set("p1", [pr("p1", 12)]);
    env.reportedFiles.set("p1:12", 3);
    await withFiles(env, "p1", 12);
    const item = await itemOf(12);
    expect(item?.actions.map((a) => a.kind)).not.toContain("merge");
    expect(item?.note).toMatch(/GitHub lists 3 changed files but 2 were read/);
  });

  it("runs the same merge once whatever order its acknowledgements are in", async () => {
    env.viewer = null;
    env.prs.set("p1", [pr("p1", 13)]);
    await withFiles(env, "p1", 13, [".github/workflows/ci.yml", "src/a.test.ts"]);
    const req = await mergeReq(13);
    expect(req.acknowledged?.length).toBe(2);
    const reversed = { ...req, acknowledged: [...(req.acknowledged ?? [])].reverse() };
    await Promise.all([env.service.act(req, false), env.service.act(reversed, false)]);
    expect(merges()).toHaveLength(1);
  });
});
