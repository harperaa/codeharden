import type { VerificationCiChecks } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { HeadChecks } from "../src/harden/verification/ci";
import {
  ciChecksFromRequired,
  deriveCiChecks,
  type RequiredCheck,
} from "../src/harden/verification/ci-list";

/**
 * How code fills a project's CI check list (§3.2, "How the list is filled"): the default
 * branch's required checks first, else the checks every merged head reported; a person's list is
 * never touched, and a list code filled under the old rule (every name any merged head reported)
 * is filled again.
 */

const run = (name: string, conclusion = "success") => ({
  name,
  status: "completed",
  conclusion,
  app: "github-actions",
});
const head = (...names: string[]): HeadChecks => ({ runs: names.map((n) => run(n)), statuses: [] });

/** Merged heads where the classifier comparison ran on one pull request only. */
const merged = [
  head("CI result", "Test (1/3)", "No looser classifier verdicts"),
  head("CI result", "Test (1/3)"),
  head("Test (1/3)", "CI result"),
];
const oldUnion: VerificationCiChecks = {
  names: ["CI result", "Test (1/3)", "No looser classifier verdicts"],
  source: "merged_prs",
  confirmedAt: null,
};
const required =
  (...checks: RequiredCheck[]) =>
  async () =>
    checks;
const failed = async (): Promise<RequiredCheck[]> => {
  throw new Error("GitHub said 403");
};

describe("deriveCiChecks", () => {
  it("leaves out a path-filtered check when filling from merged pull requests", async () => {
    const next = await deriveCiChecks(null, { required: required(), merged: async () => merged });
    expect(next).toEqual({
      names: ["CI result", "Test (1/3)"],
      source: "merged_prs",
      confirmedAt: null,
    });
  });

  it("uses the default branch's required checks, with the app each must come from", async () => {
    const next = await deriveCiChecks(null, {
      required: required(
        { context: "CI result", appId: 15368 },
        { context: "deploy", appId: null },
      ),
      merged: async () => {
        throw new Error("not read when branch protection answers");
      },
    });
    expect(next).toEqual({
      names: ["CI result", "deploy"],
      source: "branch_protection",
      appIds: { "CI result": 15368 },
      confirmedAt: null,
    });
  });

  it("replaces a list filled under the old union rule", async () => {
    const next = await deriveCiChecks(oldUnion, {
      required: required({ context: "CI result", appId: 15368 }),
      merged: async () => merged,
    });
    expect(next).toMatchObject({ names: ["CI result"], source: "branch_protection" });
    // Without branch protection, the intersection replaces it.
    const fromMerged = await deriveCiChecks(oldUnion, {
      required: required(),
      merged: async () => merged,
    });
    expect(fromMerged?.names).toEqual(["CI result", "Test (1/3)"]);
  });

  it("never changes a list a person set", async () => {
    const byPerson: VerificationCiChecks = {
      names: ["No looser classifier verdicts"],
      source: "person",
      confirmedAt: "2026-12-10T10:00:00.000Z",
    };
    const next = await deriveCiChecks(byPerson, {
      required: required({ context: "CI result", appId: 15368 }),
      merged: async () => merged,
    });
    expect(next).toBeNull();
  });

  it("falls back to merged pull requests when the required checks can't be read", async () => {
    for (const read of [failed, undefined]) {
      const next = await deriveCiChecks(oldUnion, { required: read, merged: async () => merged });
      expect(next).toMatchObject({ names: ["CI result", "Test (1/3)"], source: "merged_prs" });
    }
  });

  it("keeps a list from branch protection when a later read fails", async () => {
    const fromProtection: VerificationCiChecks = {
      names: ["CI result"],
      source: "branch_protection",
      appIds: { "CI result": 15368 },
      confirmedAt: null,
    };
    expect(
      await deriveCiChecks(fromProtection, { required: failed, merged: async () => merged }),
    ).toBeNull();
    // Branch protection answered that nothing is required any more: merged pull requests decide.
    expect(
      await deriveCiChecks(fromProtection, { required: required(), merged: async () => merged }),
    ).toMatchObject({ source: "merged_prs" });
  });

  it("leaves the list as it is when nothing is found or nothing changed", async () => {
    expect(
      await deriveCiChecks(oldUnion, { required: required(), merged: async () => [] }),
    ).toBeNull();
    expect(
      await deriveCiChecks(oldUnion, {
        required: required(),
        merged: async () => {
          throw new Error("offline");
        },
      }),
    ).toBeNull();
    const current = await deriveCiChecks(null, {
      required: required(),
      merged: async () => merged,
    });
    expect(
      await deriveCiChecks(current, { required: required(), merged: async () => merged }),
    ).toBeNull();
  });
});

describe("ciChecksFromRequired", () => {
  it("lists each name once and keeps an app a rule requires", () => {
    expect(
      ciChecksFromRequired([
        { context: "CI result", appId: null },
        { context: "CI result", appId: 15368 },
        { context: " ", appId: null },
      ]),
    ).toEqual({ names: ["CI result"], appIds: { "CI result": 15368 } });
    expect(ciChecksFromRequired([])).toBeNull();
  });

  it("never lists verification's own status, and falls back when it was the only one", async () => {
    const own = { context: "CodeHarden verification", appId: null };
    expect(ciChecksFromRequired([own, { context: "CI result", appId: 15368 }])?.names).toEqual([
      "CI result",
    ]);
    expect(ciChecksFromRequired([own])).toBeNull();
    const next = await deriveCiChecks(null, {
      required: required(own),
      merged: async () => merged,
    });
    expect(next).toMatchObject({ names: ["CI result", "Test (1/3)"], source: "merged_prs" });
  });

  it("keeps an app for a check named like an object property", () => {
    expect(
      ciChecksFromRequired([
        { context: "constructor", appId: 15368 },
        { context: "toString", appId: null },
      ])?.appIds,
    ).toEqual({ constructor: 15368 });
  });
});
