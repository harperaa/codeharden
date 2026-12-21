import {
  VERIFICATION_MERGE_ORDER_PATH_MAX,
  VERIFICATION_TEXT_MAX,
  VerificationMergeOrderEntry,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeOrder, type VerifiedPr } from "../src/harden/verification/merge-order";
import { pageOf } from "../src/harden/verification/page-actions";
import type { VerificationPorts } from "../src/harden/verification/ports";
import type { VerificationRecordDb } from "../src/harden/verification/record-db";
import { FILES_READS_PER_PASS, VerifiedFiles } from "../src/harden/verification/verified-files";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * The merge order across verified pull requests (phase 4b, `docs/codeharden-verification-design.md`
 * §3.1 "Merge order"): advice only, by code.
 */

const pr = (prNumber: number, files: string[] | null): VerifiedPr => ({
  prNumber,
  headSha: `${prNumber}`.padEnd(40, "0"),
  files,
});
const numbers = (order: ReturnType<typeof mergeOrder>) => order.map((e) => e.prNumber);

describe("the merge order", () => {
  it("lists pull requests that share nothing first, by number", () => {
    const order = mergeOrder([pr(9, ["src/c.ts"]), pr(3, ["src/a.ts"]), pr(5, ["src/b.ts"])]);
    expect(numbers(order)).toEqual([3, 5, 9]);
    expect(order.every((e) => e.after.length === 0 && e.advice === null)).toBe(true);
  });

  it("puts two that change the same file one after the other, the older first, with advice", () => {
    const order = mergeOrder([
      pr(8, ["src/shared.ts", "src/x.ts"]),
      pr(4, ["src/other.ts"]),
      pr(6, ["src/shared.ts"]),
    ]);
    expect(numbers(order)).toEqual([4, 6, 8]);
    expect(order[2]).toMatchObject({
      prNumber: 8,
      after: [{ prNumber: 6, files: ["src/shared.ts"], clashGroup: null }],
      advice: "merge #6 first; #8 will then need bringing up to date (both change src/shared.ts)",
    });
    expect(order[1]).toMatchObject({ prNumber: 6, after: [], advice: null });
  });

  it("links two that share only a clash group (dependency files)", () => {
    const order = mergeOrder([
      pr(2, ["src/a.ts"]),
      pr(11, ["package.json"]),
      pr(10, ["pnpm-lock.yaml"]),
    ]);
    expect(numbers(order)).toEqual([2, 10, 11]);
    expect(order[2]).toMatchObject({
      after: [{ prNumber: 10, files: [], clashGroup: "dependencies" }],
      advice:
        "merge #10 first; #11 will then need bringing up to date (both change dependency files)",
    });
  });

  it("keeps its advice within the contract's limit for a long path", () => {
    const long = `src/${"deep/".repeat(150)}file.ts`;
    const [, second] = mergeOrder([pr(1, [long]), pr(2, [long])]);
    expect(VerificationMergeOrderEntry.parse(second).advice?.length).toBeLessThanOrEqual(
      VERIFICATION_TEXT_MAX,
    );
  });

  it("still links two that share a path too long to name, and stays valid", () => {
    const long = `src/${"x".repeat(VERIFICATION_MERGE_ORDER_PATH_MAX)}.ts`;
    const [, second] = mergeOrder([pr(1, [long, "src/a.ts"]), pr(2, [long, "src/a.ts"])]);
    expect(second?.after).toEqual([{ prNumber: 1, files: ["src/a.ts"], clashGroup: null }]);
    expect(VerificationMergeOrderEntry.safeParse(second).success).toBe(true);
  });

  it("keeps a chain of shares together, after the ones that share nothing", () => {
    // 1–5 share a.ts, 5–9 share a migration; 3 shares nothing.
    const order = mergeOrder([
      pr(9, ["db/migrations/0002_b.sql"]),
      pr(5, ["src/a.ts", "db/migrations/0001_a.sql"]),
      pr(3, ["README.md"]),
      pr(1, ["src/a.ts"]),
    ]);
    expect(numbers(order)).toEqual([3, 1, 5, 9]);
    expect(order[3]).toMatchObject({ after: [{ prNumber: 5, clashGroup: "migrations" }] });
  });

  it("lists one whose files aren't known last, marked so", () => {
    const order = mergeOrder([pr(1, null), pr(2, ["src/a.ts"])]);
    expect(numbers(order)).toEqual([2, 1]);
    expect(order[1]).toMatchObject({ filesUnknown: true, advice: null });
  });
});

describe("the merge order on the page", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
    env.service.setMode("p1", true);
  });
  afterEach(() => env.close());

  const order = () =>
    pageOf(env.service.pageCtx(), 7).projects.find((p) => p.projectId === "p1")?.mergeOrder;

  it("lists a pull request verified on its head, its files read once from GitHub", async () => {
    await env.service.consider("p1", 7);
    await env.settle();
    expect(order()).toEqual([]);
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    const reads = env.state.detailsCalls;
    await env.settle(2);
    expect(order()).toEqual([
      { prNumber: 7, headSha: SHA_A, after: [], advice: null, filesUnknown: false },
    ]);
    // Read once per head.
    expect(env.state.detailsCalls).toBe(reads);
  });

  it("never carries the verified state to a new head", async () => {
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(2);
    expect(order()).toHaveLength(1);
    // Pushed: the new head isn't verified until its own run passes.
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    expect(order()).toEqual([]);
  });
});

describe("reading the verified heads' files", () => {
  const head = (n: number) => `${n}`.padStart(40, "a");
  /** `count` open pull requests, each verified on its head; reads of the `failing` ones throw. */
  const setup = (count: number, failing: Set<number>) => {
    const asked: number[] = [];
    const ports = {
      projects: () => [{ id: "p1" }],
      log: () => undefined,
      github: {
        isGithubProject: () => true,
        openPrs: () =>
          Array.from({ length: count }, (_, i) => ({ number: i + 1, headSha: head(i + 1) })),
        details: async (_: string, n: number) => {
          asked.push(n);
          if (failing.has(n)) throw new Error("unavailable");
          return { headSha: head(n), files: [`src/${n}.ts`] };
        },
      },
    } as unknown as VerificationPorts;
    const db = {
      status: () => ({ state: "ok" }),
      runs: ({ prNumber }: { prNumber: number }) => [{ state: "passed", headSha: head(prNumber) }],
    } as unknown as VerificationRecordDb;
    return { files: new VerifiedFiles(ports, () => db), asked };
  };

  it("reads heads not tried yet before retrying ones whose read failed", async () => {
    const failing = new Set(Array.from({ length: FILES_READS_PER_PASS }, (_, i) => i + 1));
    const { files, asked } = setup(FILES_READS_PER_PASS + 2, failing);
    await files.fill();
    await files.fill();
    const read = files.verified("p1").filter((p) => p.files !== null);
    expect(read.map((p) => p.prNumber)).toEqual([
      FILES_READS_PER_PASS + 1,
      FILES_READS_PER_PASS + 2,
    ]);
    // Each pass stays within its reads.
    expect(asked).toHaveLength(2 * FILES_READS_PER_PASS);
  });

  it("retries failed reads in turn, the longest since its last try first", async () => {
    const count = FILES_READS_PER_PASS + 3;
    const failing = new Set(Array.from({ length: count }, (_, i) => i + 1));
    const { files, asked } = setup(count, failing);
    await files.fill();
    await files.fill();
    // The second pass starts with the three the first pass didn't reach.
    expect(asked.slice(FILES_READS_PER_PASS, FILES_READS_PER_PASS + 3)).toEqual([
      FILES_READS_PER_PASS + 1,
      FILES_READS_PER_PASS + 2,
      FILES_READS_PER_PASS + 3,
    ]);
    failing.clear();
    await files.fill();
    await files.fill();
    expect(files.verified("p1").every((p) => p.files !== null)).toBe(true);
  });
});
