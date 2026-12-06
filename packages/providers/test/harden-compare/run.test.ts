import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import * as headLooks from "../../src/harden/disk-looks";
import * as headRisk from "../../src/policy/risk";
import { judgeWith, type LooksModule, type RiskModule } from "./classifiers";
import { compareClassifiers, fails, failureReport, summary } from "./compare";
import { CONTEXTS } from "./contexts";
import { allCases, committedAllowances } from "./load";

/**
 * CodeHarden: the approval classifier of the base branch against the head's (issue #107). Run by
 * the "Classifier comparison" workflow (`.github/workflows/harden-classifier-compare.yml`) on a pull
 * request that changes `src/policy/`, `src/harden/` or this harness, and skipped everywhere else:
 * it needs a copy of the base branch's `packages/providers/src`, named by `CLASSIFIER_BASE_DIR`
 * (relative to this package, or absolute). Inside this package, so it reads this checkout's
 * `@codeden/contracts`. To run it here:
 *
 *   git archive origin/harden packages/providers/src | tar -x -C packages/providers/.classifier-base --strip-components=2
 *   CLASSIFIER_BASE_DIR=.classifier-base/src pnpm exec vitest run --project @codeden/providers test/harden-compare/run.test.ts
 *
 * (create `packages/providers/.classifier-base` first; it is ignored by git.)
 */

const baseDir = process.env.CLASSIFIER_BASE_DIR;
const PACKAGE = path.resolve(import.meta.dirname, "../..");

async function load<T>(dir: string, file: string): Promise<T> {
  const url = pathToFileURL(path.resolve(PACKAGE, dir, file)).href;
  return (await import(/* @vite-ignore */ url)) as T;
}

describe.skipIf(!baseDir)("approval classifier: no verdict looser than the base branch's", () => {
  it("judges every case in every context and finds none looser", async () => {
    const dir = baseDir as string;
    const baseRisk = await load<RiskModule>(dir, "policy/risk.ts");
    const baseLooks = await load<LooksModule>(dir, "harden/disk-looks.ts");
    const base = judgeWith(baseRisk, baseLooks);
    const head = judgeWith(headRisk, headLooks);
    const cases = allCases();
    const comparison = compareClassifiers(base, head, cases, CONTEXTS, committedAllowances());

    const report = summary(comparison, cases.length, CONTEXTS.length);
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);

    expect(fails(comparison), failureReport(comparison)).toBe(false);
  }, 600_000);
});
