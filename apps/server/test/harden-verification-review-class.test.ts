import { FactoryTuning, type VerificationReviewByClass } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewSettingsKey } from "../src/harden/verification/reuse";
import {
  classReviewer,
  reviewerForClass,
  startEffort,
} from "../src/harden/verification/review-class";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * The reviewer per change class (`docs/codeharden-verification-design.md` §3.1, "Review effort by
 * change class"; phase 4b): a person's model and effort for `docs_only`, `small` and `ordinary`;
 * `sensitive` and unset classes keep the factory's reviewer; the checks are the same in every
 * class.
 */

const picked = { provider: "codex", model: "factory-model" };
const byClass: VerificationReviewByClass = {
  docs_only: { model: "light-model", effort: "low" },
  small: { model: null, effort: "medium" },
  ordinary: { model: "deep-model", effort: null },
};

describe("the reviewer per change class", () => {
  it("takes the class's model and effort, each falling back to the factory's own", () => {
    expect(reviewerForClass(picked, byClass, "docs_only")).toEqual({
      provider: "codex",
      model: "light-model",
      effort: "low",
    });
    expect(reviewerForClass(picked, byClass, "small")).toEqual({
      provider: "codex",
      model: "factory-model",
      effort: "medium",
    });
    expect(reviewerForClass(picked, byClass, "ordinary")).toEqual({
      provider: "codex",
      model: "deep-model",
      effort: null,
    });
  });

  it("keeps the factory's reviewer for a sensitive change, an unset class and no class", () => {
    const factory = { provider: "codex", model: "factory-model", effort: null };
    expect(reviewerForClass(picked, byClass, "sensitive")).toEqual(factory);
    expect(reviewerForClass(picked, {}, "small")).toEqual(factory);
    expect(reviewerForClass(picked, byClass, null)).toEqual(factory);
    // A setting stored for `sensitive` by hand is never read.
    const forged = { sensitive: { model: "light-model", effort: "low" } } as never;
    expect(reviewerForClass(picked, forged, "sensitive")).toEqual(factory);
    // An entry with nothing set is no setting.
    expect(classReviewer({ small: { model: null, effort: null } }, "small")).toBeNull();
  });

  it("passes on only an effort a session's start takes", () => {
    expect(startEffort({ provider: "codex", model: null, effort: "high" })).toBe("high");
    expect(startEffort({ provider: "codex", model: null, effort: null })).toBeNull();
    expect(startEffort({ provider: "codex", model: null, effort: "turbo" })).toBeNull();
  });

  it("makes the reuse key differ only when the class has a setting", () => {
    const base = {
      outside: false,
      tuning: FactoryTuning.parse({}),
      baseBranch: "main",
      title: "t",
      body: "b",
    };
    const plain = reviewSettingsKey(base);
    // Unset: the key a verdict stored before this setting existed was given under.
    expect(reviewSettingsKey({ ...base, classReviewer: null })).toBe(plain);
    const set = reviewSettingsKey({ ...base, classReviewer: { model: "m", effort: "low" } });
    expect(set).not.toBe(plain);
    expect(reviewSettingsKey({ ...base, classReviewer: { model: "m", effort: "high" } })).not.toBe(
      set,
    );
  });
});

describe("a run's reviewer by its change class", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
    env.service.setMode("p1", true);
  });
  afterEach(() => env.close());

  const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
  const checkNames = (runId: string) =>
    env.service.db
      .checks({ runId })
      .map((c) => c.check)
      .sort();
  const review = () => env.state.started.filter((s) => s.kind === "review").at(-1);

  async function verify(head: string) {
    env.state.pr = { ...env.state.pr, headSha: head };
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
  }

  it("starts a small change's reviewer with its class's model and effort, and records them", async () => {
    env.service.setReviewByClass("p1", { small: { model: "light-model", effort: "low" } });
    await verify(SHA_A);
    const run = runs().at(-1);
    expect(run?.changeClass).toBe("small");
    expect(review()).toMatchObject({ provider: "codex", model: "light-model", effort: "low" });
    expect(run?.reviewerUsed).toEqual({ provider: "codex", model: "light-model", effort: "low" });
    const started = env.service.db.records({ kinds: ["run.started"] }).at(-1);
    expect(started?.payload).toMatchObject({
      reviewerUsed: { model: "light-model", effort: "low" },
    });
  });

  it("starts a sensitive change's reviewer as the factory's, whatever the other classes say", async () => {
    env.service.setReviewByClass("p1", {
      docs_only: { model: "light-model", effort: "low" },
      small: { model: "light-model", effort: "low" },
      ordinary: { model: "light-model", effort: "low" },
    });
    env.state.pr = { ...env.state.pr, files: ["src/a.ts", ".github/workflows/ci.yml"] };
    await verify(SHA_A);
    expect(runs().at(-1)?.changeClass).toBe("sensitive");
    expect(review()).toMatchObject({ provider: "codex", model: null, effort: null });
    expect(runs().at(-1)?.reviewerUsed).toEqual({ provider: "codex", model: null, effort: null });
  });

  it("starts an unset class's reviewer as the factory's", async () => {
    env.service.setReviewByClass("p1", { docs_only: { model: "light-model", effort: "low" } });
    await verify(SHA_A);
    expect(runs().at(-1)?.changeClass).toBe("small");
    expect(review()).toMatchObject({ model: null, effort: null });
  });

  it("judges the same checks whatever the class's reviewer", async () => {
    await verify(SHA_A);
    const plain = runs().at(-1);
    env.service.setReviewByClass("p1", { small: { model: "light-model", effort: "low" } });
    await verify(SHA_B);
    const set = runs().at(-1);
    expect(plain?.id).not.toBe(set?.id);
    expect(plain?.state).toBe("passed");
    expect(set?.state).toBe("passed");
    expect(checkNames(set?.id as string)).toEqual(checkNames(plain?.id as string));
  });
});
