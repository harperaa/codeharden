import type { GithubCheck, GithubPr } from "@codeden/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { CiAnswers } from "../src/harden/ci-answers";
import { CI_SETTLED_MS } from "../src/harden/ci-checks";
import { VERIFICATION_STATUS_CONTEXT } from "../src/harden/verification/ci";
import { GithubRateLimitError } from "../src/services/github/client";
import { pr } from "./support/dashboard-env";

/** The one answer to "did CI pass" that the merge rule and the Verification page share. */

const check = (name: string, conclusion: GithubCheck["conclusion"] = "success"): GithubCheck => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  url: null,
});

function withChecks(number: number, checks: GithubCheck[], headSha = "a".repeat(40)): GithubPr {
  const count = (test: (c: GithubCheck) => boolean) => checks.filter(test).length;
  const pending = count((c) => c.conclusion === null);
  const failed = count((c) => c.conclusion === "failure");
  return pr("p1", number, {
    headSha,
    checks: {
      state: failed ? "failure" : pending ? "pending" : "success",
      total: checks.length,
      passed: checks.length - pending - failed,
      failed,
      pending,
      checks,
    },
  });
}

let answers: CiAnswers;
let now: number;
let asked: number[];
let answer: (n: number) => number | null;

const pass = (...open: GithubPr[]) =>
  answers.refresh(
    open,
    {
      count: async (p) => {
        asked.push(p.number);
        return answer(p.number);
      },
    },
    () => now,
  );

beforeEach(() => {
  answers = new CiAnswers();
  now = Date.parse("2026-12-30T10:00:00.000Z");
  asked = [];
  answer = () => 2;
});

describe("CiAnswers", () => {
  it("asks only when every check has finished without a failure, and once for a pass", async () => {
    const running = withChecks(1, [check("test", null)]);
    const failed = withChecks(2, [check("test", "failure")]);
    const done = withChecks(3, [check("test"), check(VERIFICATION_STATUS_CONTEXT, null)]);
    await pass(running, failed, done);
    await pass(running, failed, done);
    expect(asked).toEqual([3]);
    expect([running, failed, done].map((p) => answers.of(p))).toEqual([null, null, true]);
  });

  it("holds for exactly the checks it was given for", async () => {
    await pass(withChecks(1, [check("test")]));
    expect(answers.of(withChecks(1, [check("test"), check("CI result")]))).toBeNull();
    expect(answers.of(withChecks(1, [check("test")], "b".repeat(40)))).toBeNull();
    // Verification's own status moving on changes nothing.
    const own = check(VERIFICATION_STATUS_CONTEXT, "failure");
    expect(answers.of(withChecks(1, [check("test"), own]))).toBe(true);
  });

  it("asks again after a no, less often as it stays one", async () => {
    answer = () => null;
    const open = withChecks(1, [check("test")]);
    await pass(open);
    expect(answers.of(open)).toBe(false);
    now += CI_SETTLED_MS - 1;
    await pass(open);
    expect(asked).toHaveLength(1);
    now += 1;
    await pass(open);
    now += CI_SETTLED_MS;
    await pass(open);
    now += CI_SETTLED_MS;
    await pass(open);
    expect(asked).toHaveLength(3);
    answer = () => 1;
    now += 4 * 60_000;
    await pass(open);
    expect(answers.of(open)).toBe(true);
  });

  it("knows nothing when GitHub can't say, and goes on with the next", async () => {
    answer = (n) => {
      if (n === 1) throw new Error("GitHub is down");
      return 1;
    };
    const [first, second] = [withChecks(1, [check("test")]), withChecks(2, [check("test")])];
    await pass(first, second);
    expect([answers.of(first), answers.of(second)]).toEqual([null, true]);
  });

  it("stops at a rate limit, asks a few per pass, and reaches everyone", async () => {
    const open = [1, 2, 3, 4, 5, 6].map((n) => withChecks(n, [check("test")]));
    answer = () => {
      throw new GithubRateLimitError(now + 60_000);
    };
    await pass(...open);
    expect(asked).toHaveLength(1);
    answer = () => null;
    await pass(...open);
    await pass(...open);
    expect(new Set(asked).size).toBe(6);
  });
});
