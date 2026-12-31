import {
  DASHBOARD_ACK_PATHS_MAX,
  type DashboardItemState,
  type GithubCheck,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { EMPTY_FACTORY_VIEW } from "../src/harden/dashboard/deps";
import { type PrFacts, prFacts, prState } from "../src/harden/dashboard/facts";
import {
  LARGE_CHANGE_FILES,
  LARGE_CHANGE_LINES,
  mergeAcknowledgements,
  mergeBlockers,
  mergeNote,
} from "../src/harden/dashboard/merge-rule";
import { VERIFICATION_STATUS_CONTEXT } from "../src/harden/verification/ci";
import { pr, T0 } from "./support/dashboard-env";

/**
 * The merge rule on its own (`merge-rule.ts`). The route suite
 * (`harden-dashboard-merge-tiers.test.ts`) walks the common blockers end to end; this one pins
 * every fail-closed blocker, the state fallbacks and the acknowledgements' thresholds.
 */

/** Facts for a pull request that may be merged from here with nothing to acknowledge. */
function facts(over: Partial<PrFacts> = {}, shown: Partial<PrFacts["shown"]> = {}): PrFacts {
  return {
    shown: {
      number: 1,
      url: "https://github.com/acme/p1/pull/1",
      headSha: "a".repeat(40),
      headBranch: "feature",
      baseBranch: "main",
      author: "dev",
      draft: false,
      checks: { total: 1, passed: 1, failed: 0, pending: 0 },
      failingChecks: [],
      reviewDecision: "approved",
      approvals: 1,
      mergeable: "mergeable",
      additions: 10,
      deletions: 2,
      changedFiles: 2,
      sensitive: [],
      protectedPaths: [],
      openedAt: null,
      fingerprint: "f",
      ...shown,
    },
    sync: false,
    held: false,
    trustedAuthor: true,
    approvedByOthersOnly: false,
    filesRead: true,
    labelsRead: true,
    truncated: false,
    filesMismatch: null,
    unusualPaths: 0,
    syncRuleMissing: false,
    mergeMethod: "merge",
    protectedCount: 0,
    ackFiles: [],
    ackFileCount: 0,
    acks: [],
    manyFiles: false,
    tests: 1,
    source: 1,
    docsOnly: false,
    sensitiveCount: 0,
    recentReverts: 0,
    ageDays: 1,
    staleDays: 0,
    ...over,
  } as PrFacts;
}

const none = { hold: null } as const;

describe("mergeBlockers", () => {
  it("offers Merge for a ready or waiting pull request with clean facts", () => {
    expect(mergeBlockers(facts(), "ready", none)).toEqual([]);
    expect(mergeBlockers(facts(), "waiting", none)).toEqual([]);
  });

  it("blocks each case that can't be known, failing closed", () => {
    const cases: Array<[string, PrFacts, string]> = [
      [
        "unknown mergeability",
        facts({}, { mergeable: "unknown" }),
        "GitHub hasn't said yet whether it merges cleanly",
      ],
      ["files not read", facts({ filesRead: false }), "its changed files aren't read yet"],
      ["labels not read", facts({ labelsRead: false }), "its labels couldn't be read yet"],
      [
        "no sync rule report",
        facts({ syncRuleMissing: true }),
        "the sync rule hasn't reported on it yet",
      ],
      [
        "truncated file list",
        facts({ truncated: true }),
        "more files changed than the Dashboard reads: review it on the pull request",
      ],
      [
        "GitHub's count differs",
        facts({ filesMismatch: { read: 3, github: 4 } }),
        "GitHub lists 4 changed files but 3 were read: review it on the pull request",
      ],
      [
        "unusual characters",
        facts({ unusualPaths: 1 }),
        "a changed file's name has unusual characters: review it on the pull request",
      ],
      ["unknown head", facts({}, { headSha: null }), "its head commit isn't known"],
      ["a linked issue on hold", facts({ held: true }), "a linked issue is on hold"],
      ["a draft", facts({}, { draft: true }), "it is a draft"],
    ];
    for (const [what, f, reason] of cases) {
      expect(mergeBlockers(f, "ready", none), what).toEqual([reason]);
    }
  });

  it("blocks a held session, and holds that can't be read", () => {
    expect(mergeBlockers(facts(), "ready", { hold: "held" })).toEqual([
      "its session is on a security hold",
    ]);
    expect(mergeBlockers(facts(), "ready", { hold: "unreadable" })).toEqual([
      "the security holds can't be read",
    ]);
  });

  it("names one check reason: failed before running before none passed", () => {
    const checks = (failed: number, pending: number, passed: number) =>
      facts({}, { checks: { total: failed + pending + passed, passed, failed, pending } });
    expect(mergeBlockers(checks(1, 1, 0), "ready", none)).toEqual(["a check failed"]);
    expect(mergeBlockers(checks(0, 1, 0), "ready", none)).toEqual(["checks are still running"]);
    expect(mergeBlockers(checks(0, 0, 0), "ready", none)).toEqual(["no check passed"]);
  });

  it("blocks while CI isn't known to have passed, whatever the counts say", () => {
    expect(mergeBlockers(facts({ ciPassed: true }), "ready", none)).toEqual([]);
    expect(mergeBlockers(facts({ ciPassed: null }), "ready", none)).toEqual([
      "it isn't known yet whether all of its CI passed",
    ]);
    expect(mergeBlockers(facts({ ciPassed: false }), "ready", none)).toEqual([
      "a CI check it needs hasn't passed yet",
    ]);
    const clean = facts();
    expect(prState(clean, false)).toBe("ready");
    expect(prState({ ...clean, ciPassed: true }, false)).toBe("ready");
    expect(prState({ ...clean, ciPassed: null }, false)).toBe("waiting");
    expect(prState({ ...clean, ciPassed: false }, false)).toBe("waiting");
  });

  it("leaves verification's own status out, pending or failed", () => {
    const of = (own: GithubCheck | null) => {
      const checks: GithubCheck[] = [
        { name: "test", status: "completed", conclusion: "success", url: null },
        ...(own ? [own] : []),
      ];
      const pending = own?.status === "in_progress" ? 1 : 0;
      const failed = own && !pending ? 1 : 0;
      const state = failed ? "failure" : pending ? "pending" : "success";
      return prFacts({
        pr: pr("p1", 42, {
          checks: { state, total: checks.length, passed: 1, failed, pending, checks },
        }),
        files: null,
        factory: EMPTY_FACTORY_VIEW,
        trusted: new Set(["owner"]),
        now: T0,
      }).shown;
    };
    const own = { name: VERIFICATION_STATUS_CONTEXT, url: null };
    const without = of(null);
    expect(without.checks).toMatchObject({ total: 1, passed: 1, failed: 0, pending: 0 });
    // The fingerprint included: its status moving on doesn't undo what a person looked at.
    expect(of({ ...own, status: "in_progress", conclusion: null })).toEqual(without);
    expect(of({ ...own, status: "completed", conclusion: "failure" })).toEqual(without);
  });

  it("asks for the files to be read before reporting labels", () => {
    expect(mergeBlockers(facts({ filesRead: false, labelsRead: false }), "ready", none)).toEqual([
      "its changed files aren't read yet",
    ]);
  });

  it("blocks more protected or sensitive files than the dialog can list", () => {
    const atMax = facts({ ackFileCount: DASHBOARD_ACK_PATHS_MAX });
    expect(mergeBlockers(atMax, "ready", none)).toEqual([]);
    const over = facts({ ackFileCount: DASHBOARD_ACK_PATHS_MAX + 1 });
    expect(mergeBlockers(over, "ready", none)).toEqual([
      `it changes ${DASHBOARD_ACK_PATHS_MAX + 1} protected or sensitive files, more than can be listed here: review them on the pull request`,
    ]);
  });

  it("lists every reason at once, the upstream sync first", () => {
    const f = facts({ sync: true, held: true }, { draft: true, mergeable: "conflicting" });
    expect(mergeBlockers(f, "ready", { hold: "held" })).toEqual([
      "an upstream sync: the owner decides",
      "its session is on a security hold",
      "it is a draft",
      "it conflicts with its base",
      "a linked issue is on hold",
    ]);
  });

  it("falls back to the item's state only when nothing else blocks", () => {
    const fallback: Array<[DashboardItemState, string]> = [
      ["review_required", "it needs a review"],
      ["in_progress", "the factory is still working on it"],
      ["failing", "it isn't ready to merge"],
      ["held", "it isn't ready to merge"],
    ];
    for (const [state, reason] of fallback) {
      expect(mergeBlockers(facts(), state, none), state).toEqual([reason]);
    }
    // A real blocker replaces the state's reason instead of adding to it.
    expect(mergeBlockers(facts({}, { draft: true }), "review_required", none)).toEqual([
      "it is a draft",
    ]);
  });
});

describe("mergeAcknowledgements", () => {
  it("asks for nothing on a trusted, tested, ordinary change", () => {
    expect(mergeAcknowledgements(facts())).toEqual([]);
  });

  it("lists the protected and sensitive files in one acknowledgement", () => {
    const files = [
      { path: ".github/workflows/ci.yml", why: ["protected", "CI and release"] },
      { path: "src/auth/login.ts", why: ["Auth, tokens, secrets"] },
    ];
    const [one] = mergeAcknowledgements(facts({ ackFiles: files.slice(0, 1), ackFileCount: 1 }));
    expect(one).toMatchObject({
      id: "protected_files",
      reason: "Changes 1 protected or sensitive file.",
      confirm: "I reviewed the changes to this file",
    });
    const [two] = mergeAcknowledgements(facts({ ackFiles: files, ackFileCount: 2 }));
    expect(two).toMatchObject({
      reason: "Changes 2 protected or sensitive files.",
      confirm: "I reviewed the changes to these 2 files",
      files,
    });
  });

  it("names an untrusted author, or says it's unknown", () => {
    const [named] = mergeAcknowledgements(facts({ trustedAuthor: false }));
    expect(named).toMatchObject({ id: "untrusted_author", confirm: "I trust dev for this change" });
    const [unknown] = mergeAcknowledgements(facts({ trustedAuthor: false }, { author: null }));
    expect(unknown?.confirm).toBe("I trust an unknown author for this change");
  });

  it("counts a very large change only past either threshold, once the files were read", () => {
    const ids = (f: PrFacts) => mergeAcknowledgements(f).map((a) => a.id);
    const lines = (additions: number, deletions: number) => facts({}, { additions, deletions });
    expect(ids(lines(LARGE_CHANGE_LINES, 0))).toEqual([]);
    expect(ids(lines(LARGE_CHANGE_LINES - 1, 2))).toEqual(["large_change"]);
    expect(ids(facts({}, { changedFiles: LARGE_CHANGE_FILES }))).toEqual([]);
    expect(ids(facts({}, { changedFiles: LARGE_CHANGE_FILES + 1 }))).toEqual(["large_change"]);
    const [large] = mergeAcknowledgements(lines(2500, 30));
    expect(large?.reason).toBe("A very large change: +2500 −30 in 2 files.");
    // Before the files are read the counts aren't the head's (and Merge is blocked anyway).
    expect(ids(facts({ filesRead: false }, { additions: 9_999, changedFiles: 999 }))).toEqual([]);
  });

  it("asks about source without tests, but not for documentation or before the files are read", () => {
    const ids = (f: PrFacts) => mergeAcknowledgements(f).map((a) => a.id);
    const [noTests] = mergeAcknowledgements(facts({ tests: 0, source: 3 }));
    expect(noTests).toMatchObject({
      id: "no_tests",
      reason: "3 source files changed and no test changed.",
    });
    expect(ids(facts({ tests: 0, source: 0 }))).toEqual([]);
    expect(ids(facts({ tests: 0, source: 2, docsOnly: true }))).toEqual([]);
    expect(ids(facts({ tests: 0, source: 2, filesRead: false }))).toEqual([]);
  });

  it("keeps a fixed order and the contract's lengths, however long the author's name", () => {
    const long = "x".repeat(500);
    const acks = mergeAcknowledgements(
      facts(
        { ackFileCount: 1, ackFiles: [], trustedAuthor: false, tests: 0, source: 1 },
        { author: long, additions: 5_000 },
      ),
    );
    expect(acks.map((a) => a.id)).toEqual([
      "protected_files",
      "untrusted_author",
      "large_change",
      "no_tests",
    ]);
    for (const a of acks) {
      expect(a.reason.length).toBeLessThanOrEqual(400);
      expect(a.confirm.length).toBeLessThanOrEqual(300);
    }
  });
});

describe("mergeNote", () => {
  it("is null when Merge is offered, and joins the reasons otherwise", () => {
    expect(mergeNote([])).toBeNull();
    expect(mergeNote(["it is a draft", "a check failed"])).toBe(
      "Merge isn't offered here: it is a draft; a check failed.",
    );
  });

  it("stays within 400 characters", () => {
    expect(mergeNote(Array(50).fill("a long reason that repeats"))?.length).toBe(400);
  });
});
