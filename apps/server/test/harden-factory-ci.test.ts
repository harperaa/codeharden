import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FactoryLoop } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  HARDEN_NO_CI_ACTION,
  HARDEN_NO_CI_STUCK,
  HARDEN_NO_CI_WAIT,
  hardenKeepsStuckCi,
  hardenNoCiDecision,
  hardenRequiresCi,
} from "../src/harden/factory-ci";

/**
 * With "Require CI" on, CodeHarden's factory merges a pull request only on checks GitHub
 * reported, and an item stuck because CI could never run waits for the person
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`). The factory's own suites (`harden-factory-ownership*`)
 * pin the outcome end to end; these pin the pieces, and upstream's `ci-watch.ts` and
 * `legacy-ci.ts` when the tree has them.
 */

describe("the factory's CI rule", () => {
  it("never merges a pull request no CI applies to while CI is required", () => {
    expect(hardenNoCiDecision("absent", true, false)).toEqual({ wait: HARDEN_NO_CI_WAIT });
    expect(hardenNoCiDecision("absent", true, true)).toEqual({
      wait: HARDEN_NO_CI_WAIT,
      stuck: HARDEN_NO_CI_STUCK,
      action: HARDEN_NO_CI_ACTION,
    });
    // The reason the factory has always given, which the person (and the legacy check) know.
    expect(HARDEN_NO_CI_STUCK).toMatch(/^CI can never run on this repository:/);
  });

  it("names the same two ways out on the held item and in its notice", () => {
    for (const said of [HARDEN_NO_CI_WAIT, HARDEN_NO_CI_ACTION]) {
      expect(said).toContain("Add a CI workflow");
      expect(said).toContain('turn off "Require CI" for this project');
    }
    expect(HARDEN_NO_CI_WAIT).toContain("No CI applies");
    expect(HARDEN_NO_CI_ACTION).toContain("retry the item");
  });

  it("leaves every other case to upstream", () => {
    expect(hardenNoCiDecision("absent", false, true)).toBeNull();
    for (const other of ["required", "configured", "unknown", undefined])
      expect(hardenNoCiDecision(other, true, true)).toBeNull();
  });

  it("requires CI only of a project on GitHub", () => {
    const loop = (requireCi: boolean) => ({ tuning: { requireCi } }) as FactoryLoop;
    expect(hardenRequiresCi(loop(true), { kind: "github" })).toBe(true);
    expect(hardenRequiresCi(loop(false), { kind: "github" })).toBe(false);
    expect(hardenRequiresCi(loop(true), { kind: "local" })).toBe(false);
  });

  it("keeps items stuck because CI could never run for the person", () => {
    expect(hardenKeepsStuckCi()).toBe(true);
  });
});

const watchUrl = new URL("../src/services/factory/ci-watch.ts", import.meta.url);
const legacyUrl = new URL("../src/services/factory/legacy-ci.ts", import.meta.url);
const upstream = existsSync(fileURLToPath(watchUrl)) && existsSync(fileURLToPath(legacyUrl));

describe.runIf(upstream)("upstream's factory, guarded", () => {
  const on = (kind: string) => ({ ciGraceMs: 60_000, projects: { get: () => ({ kind }) } });
  const ctx = on("github");
  const item = { projectId: "p", source: "issue", nudges: {} };
  const pr = { checks: "none", mergeable: "mergeable", mergeState: "clean" };
  const loop = (requireCi: boolean) => ({ tuning: { requireCi, watchTimeoutMin: 60 } });

  it("waits, then is stuck, instead of merging without CI", async () => {
    const { inspectCi } = await import(/* @vite-ignore */ watchUrl.href);
    const read = { pr, expected: "absent" };
    const early = inspectCi(ctx, loop(true), item, read, { age: 1_000, headAge: 1_000 }, false);
    expect(early).toEqual({ wait: HARDEN_NO_CI_WAIT });
    const late = inspectCi(ctx, loop(true), item, read, { age: 90_000, headAge: 90_000 }, false);
    expect(late).toMatchObject({ stuck: HARDEN_NO_CI_STUCK });
    expect(late.absent).toBeUndefined();
    // With "Require CI" off the factory skips the CI check, as it always did.
    const off = inspectCi(ctx, loop(false), item, read, { age: 1_000, headAge: 1_000 }, false);
    expect(off).toEqual({ absent: true });
  });

  it("skips CI in a project without GitHub that lists no checks", async () => {
    const { inspectCi } = await import(/* @vite-ignore */ watchUrl.href);
    const read = { pr, expected: "absent" };
    const times = { age: 90_000, headAge: 90_000 };
    expect(inspectCi(on("local"), loop(true), item, read, times, false)).toEqual({ absent: true });
  });

  it("waits for the checks of a project without GitHub that lists some", async () => {
    const { inspectCi } = await import(/* @vite-ignore */ watchUrl.href);
    const read = { pr, expected: "configured" };
    const times = { age: 1_000, headAge: 1_000 };
    const decided = inspectCi(on("local"), loop(true), item, read, times, false);
    expect(decided.absent).toBeUndefined();
  });

  it("leaves an item stuck because CI could never run as it is", async () => {
    const { legacyCiWait, pendingCiRecheck } = await import(/* @vite-ignore */ legacyUrl.href);
    const stuck = {
      stage: "failed",
      failureKind: "stuck",
      source: "issue",
      pr: { number: 3, state: "open" },
      reason: `${HARDEN_NO_CI_STUCK} (CI never started on abcdef0)`,
      note: null,
      checks: [{ name: "ci", state: "fail", detail: "CI never started" }],
    };
    expect(legacyCiWait(stuck)).toBe(false);
    expect(pendingCiRecheck(stuck)).toBe(stuck);
  });
});
