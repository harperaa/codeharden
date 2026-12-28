import type { GithubIssue, GithubPr } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  EMPTY_CHECKS,
  type GithubIssueRow,
  type GithubPrRow,
  issueToRow,
  prToRow,
  rowToIssue,
  rowToPr,
} from "../src/services/github/rows";

// The projection rows of `github_issues` / `github_prs` (`rows.ts`). Every GitHub event is
// replayed through these, and the sync diffs the next poll against what they read back, so a
// field lost or changed on the way is a wrong event on the next poll.

const AT = "2026-12-01T10:00:00.000Z";
const SYNCED = "2026-12-01T11:00:00.000Z";

const issue: GithubIssue = {
  projectId: "p1",
  number: 7,
  title: "Crash on start",
  state: "closed",
  url: "https://github.com/acme/widgets/issues/7",
  labels: ["bug", "factory"],
  author: "reporter",
  body: "It crashes.",
  comments: 2,
  createdAt: AT,
  updatedAt: AT,
  closedAt: AT,
  stateReason: "not_planned",
  sessionIds: [],
};

const pr: GithubPr = {
  id: "p1:9",
  projectId: "p1",
  number: 9,
  title: "Fix the crash",
  state: "open",
  url: "https://github.com/acme/widgets/pull/9",
  author: "agent",
  headBranch: "fix/crash",
  baseBranch: "main",
  headSha: "a".repeat(40),
  checks: {
    state: "failure",
    total: 2,
    passed: 1,
    failed: 1,
    pending: 0,
    checks: [{ name: "ci", status: "completed", conclusion: "failure", url: null }],
  },
  reviewDecision: "changes_requested",
  reviews: [
    {
      id: "r1",
      author: "lead",
      authorAssociation: "collaborator",
      state: "changes_requested",
      body: "Please add a test.",
      submittedAt: AT,
      url: null,
    },
  ],
  mergeable: "conflicting",
  linkedIssues: [7],
  requestedReviewers: ["acme/core", "lead"],
  commits: [{ sha: "b".repeat(40), message: "fix: crash" }],
  sessionId: "s1",
  createdAt: AT,
  updatedAt: AT,
  mergedAt: null,
  closedAt: null,
};

describe("issue rows", () => {
  it("round-trips an issue, with the sessions given on read", () => {
    const row = issueToRow(issue, SYNCED);
    expect(row).toMatchObject({ etag: null, syncedAt: SYNCED, stateReason: "not_planned" });
    expect(rowToIssue(row)).toEqual(issue);
    expect(rowToIssue(row, ["s1"]).sessionIds).toEqual(["s1"]);
  });

  it("stores no state reason as null", () => {
    const { stateReason: _drop, ...older } = issue;
    expect(issueToRow(older as GithubIssue, SYNCED).stateReason).toBeNull();
  });

  it("reads a state reason this build doesn't know as none", () => {
    const row: GithubIssueRow = { ...issueToRow(issue, SYNCED), stateReason: "reopened" };
    expect(rowToIssue(row).stateReason).toBeNull();
  });

  it("refuses a row that isn't an issue any more", () => {
    const row = { ...issueToRow(issue, SYNCED), url: "not a url" } as GithubIssueRow;
    expect(() => rowToIssue(row)).toThrow();
  });
});

describe("pull request rows", () => {
  it("round-trips a pull request, its reviews, checks and requests included", () => {
    const row = prToRow(pr, SYNCED);
    expect(row).toMatchObject({ etag: null, syncedAt: SYNCED });
    expect(rowToPr(row)).toEqual(pr);
  });

  it("keeps a PR without review requests apart from one whose requests were never tracked", () => {
    // `diffPr` treats an absent field as "unknown", so every request would otherwise look new.
    const none = rowToPr(prToRow({ ...pr, requestedReviewers: [] }, SYNCED));
    expect(none.requestedReviewers).toEqual([]);
    const { requestedReviewers: _drop, ...untracked } = pr;
    const row = prToRow(untracked, SYNCED);
    expect(row.requestedReviewers).toBeNull();
    expect(rowToPr(row)).not.toHaveProperty("requestedReviewers");
  });

  it("derives the id from the project and number, not from the row", () => {
    const row: GithubPrRow = { ...prToRow(pr, SYNCED), projectId: "p2", number: 12 };
    expect(rowToPr(row).id).toBe("p2:12");
  });

  it("reads a row without checks as no checks", () => {
    const row = { ...prToRow(pr, SYNCED), checks: null } as unknown as GithubPrRow;
    expect(rowToPr(row).checks).toEqual(EMPTY_CHECKS);
  });

  it("round-trips a merged pull request without a session", () => {
    const merged: GithubPr = {
      ...pr,
      state: "merged",
      mergedAt: SYNCED,
      closedAt: SYNCED,
      sessionId: null,
      headSha: null,
    };
    expect(rowToPr(prToRow(merged, SYNCED))).toEqual(merged);
  });

  it("refuses a row with a state the contract doesn't have", () => {
    const row = { ...prToRow(pr, SYNCED), state: "abandoned" } as unknown as GithubPrRow;
    expect(() => rowToPr(row)).toThrow();
  });
});
