import type { GithubIssue, GithubPr, NewEvent } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { diffIssue, diffPr, type RestIssue, toGithubIssue } from "../src/services/github/diff";

// The sync's event semantics (`diff.ts`): what GitHub says now against what was projected. These
// events start automations, mark sessions done on a merge and judge CI, so a wrong or missing
// event is a wrong action, and a duplicate is the same action twice.

const AT = "2026-12-01T10:00:00.000Z";
const LATER = "2026-12-02T10:00:00.000Z";

function rest(patch: Partial<RestIssue> = {}): RestIssue {
  return {
    number: 7,
    title: "Crash on start",
    state: "open",
    html_url: "https://github.com/acme/widgets/issues/7",
    labels: [],
    user: { login: "reporter" },
    body: "It crashes.",
    comments: 0,
    created_at: AT,
    updated_at: AT,
    closed_at: null,
    ...patch,
  };
}

function issue(patch: Partial<GithubIssue> = {}): GithubIssue {
  return { ...toGithubIssue("p1", rest()), ...patch };
}

function pr(patch: Partial<GithubPr> = {}): GithubPr {
  return {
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
    checks: { state: "pending", total: 1, passed: 0, failed: 0, pending: 1, checks: [] },
    reviewDecision: "review_required",
    reviews: [],
    mergeable: "mergeable",
    linkedIssues: [7],
    requestedReviewers: [],
    commits: [],
    sessionId: "s1",
    createdAt: AT,
    updatedAt: AT,
    mergedAt: null,
    closedAt: null,
    ...patch,
  };
}

const types = (events: NewEvent[]) => events.map((e) => e.type);
const payloadOf = (events: NewEvent[], type: string) =>
  events.find((e) => e.type === type)?.payload as Record<string, unknown> | undefined;

describe("toGithubIssue", () => {
  it("reads labels given as strings or objects and drops nameless ones", () => {
    const read = toGithubIssue(
      "p1",
      rest({ labels: ["bug", { name: "factory" }, { name: null }, {}, { name: "" }] }),
    );
    expect(read.labels).toEqual(["bug", "factory"]);
  });

  it("keeps a closed issue's state reason, and only a known one", () => {
    const closed = (state_reason: string | null | undefined) =>
      toGithubIssue("p1", rest({ state: "closed", closed_at: LATER, state_reason })).stateReason;
    expect(closed("completed")).toBe("completed");
    expect(closed("not_planned")).toBe("not_planned");
    expect(closed("duplicate")).toBe("duplicate");
    expect(closed("reopened")).toBeNull();
    expect(closed("something_new")).toBeNull();
    expect(closed(null)).toBeNull();
    expect(closed(undefined)).toBeNull();
  });

  it("gives an open issue no state reason, whatever GitHub sends", () => {
    expect(toGithubIssue("p1", rest({ state_reason: "completed" })).stateReason).toBeNull();
  });

  it("reads any state but closed as open, and a deleted user or missing body as null", () => {
    const read = toGithubIssue("p1", rest({ state: "weird", user: null, body: undefined }));
    expect(read).toMatchObject({ state: "open", author: null, body: null, sessionIds: [] });
  });
});

describe("diffIssue", () => {
  it("opens an issue seen for the first time", () => {
    const events = diffIssue(undefined, issue());
    expect(types(events)).toEqual(["issue.opened"]);
  });

  it("imports an issue created before the project's first import as an update, not an opening", () => {
    const events = diffIssue(undefined, issue({ createdAt: AT }), { importedBefore: LATER });
    expect(events).toEqual([
      expect.objectContaining({
        type: "issue.updated",
        payload: expect.objectContaining({ changes: ["imported"] }),
      }),
    ]);
    // Created after the import started: a new issue.
    const fresh = diffIssue(undefined, issue({ createdAt: LATER }), { importedBefore: AT });
    expect(types(fresh)).toEqual(["issue.opened"]);
  });

  it("emits nothing when nothing changed", () => {
    expect(diffIssue(issue(), issue())).toEqual([]);
  });

  it("emits issue.labeled with only the labels added", () => {
    const events = diffIssue(issue({ labels: ["bug"] }), issue({ labels: ["bug", "factory"] }));
    expect(types(events)).toEqual(["issue.labeled"]);
    expect(payloadOf(events, "issue.labeled")?.added).toEqual(["factory"]);
  });

  it("reports a removed label as an update, never as labeled", () => {
    const events = diffIssue(issue({ labels: ["bug", "factory"] }), issue({ labels: ["bug"] }));
    expect(types(events)).toEqual(["issue.updated"]);
    expect(payloadOf(events, "issue.updated")?.changes).toEqual(["labels"]);
  });

  it("reports a label swapped for another as labeled and updated", () => {
    const events = diffIssue(issue({ labels: ["bug"] }), issue({ labels: ["factory"] }));
    expect(types(events)).toEqual(["issue.labeled", "issue.updated"]);
    expect(payloadOf(events, "issue.labeled")?.added).toEqual(["factory"]);
    expect(payloadOf(events, "issue.updated")?.changes).toEqual(["labels"]);
  });

  it("emits issue.commented when comments were added, and an update when one was deleted", () => {
    const more = diffIssue(issue({ comments: 1 }), issue({ comments: 3 }));
    expect(types(more)).toEqual(["issue.commented"]);
    expect(payloadOf(more, "issue.commented")?.comments).toEqual([]);
    const fewer = diffIssue(issue({ comments: 3 }), issue({ comments: 2 }));
    expect(types(fewer)).toEqual(["issue.updated"]);
    expect(payloadOf(fewer, "issue.updated")?.changes).toEqual(["comments"]);
  });

  it("lists every changed field in one update", () => {
    const events = diffIssue(
      issue(),
      issue({ title: "Crash on start (macOS)", body: "It crashes on macOS.", state: "closed" }),
    );
    expect(types(events)).toEqual(["issue.updated"]);
    expect(payloadOf(events, "issue.updated")?.changes).toEqual(["title", "body", "state"]);
  });

  it("treats a missing body and an empty one as the same", () => {
    expect(diffIssue(issue({ body: null }), issue({ body: "" }))).toEqual([]);
  });

  it("reports a new state reason only when the state itself stayed", () => {
    const closed = issue({ state: "closed", stateReason: "completed" });
    const reason = diffIssue(closed, { ...closed, stateReason: "not_planned" });
    expect(payloadOf(reason, "issue.updated")?.changes).toEqual(["state_reason"]);
    const reopened = diffIssue(closed, issue());
    expect(payloadOf(reopened, "issue.updated")?.changes).toEqual(["state"]);
  });

  it("never carries the projection's session links in the event", () => {
    const events = diffIssue(undefined, issue({ sessionIds: ["s1", "s2"] }));
    const opened = payloadOf(events, "issue.opened") as { issue: GithubIssue } | undefined;
    expect(opened?.issue.sessionIds).toEqual([]);
  });
});

describe("diffPr: first sight", () => {
  it("opens a new PR, with its session", () => {
    const events = diffPr(undefined, pr());
    expect(types(events)).toEqual(["pr.opened"]);
    expect(events[0]?.sessionId).toBe("s1");
  });

  it("opens and merges, or opens and closes, a PR first seen finished", () => {
    expect(types(diffPr(undefined, pr({ state: "merged", mergedAt: LATER })))).toEqual([
      "pr.opened",
      "pr.merged",
    ]);
    expect(types(diffPr(undefined, pr({ state: "closed", closedAt: LATER })))).toEqual([
      "pr.opened",
      "pr.closed",
    ]);
  });

  it("asks for the reviewers of a new open PR, and of no finished one", () => {
    const open = diffPr(undefined, pr({ requestedReviewers: ["lead"] }));
    expect(types(open)).toEqual(["pr.opened", "pr.review_requested"]);
    expect(payloadOf(open, "pr.review_requested")?.reviewers).toEqual(["lead"]);
    const merged = diffPr(undefined, pr({ state: "merged", requestedReviewers: ["lead"] }));
    expect(types(merged)).toEqual(["pr.opened", "pr.merged"]);
  });

  it("imports a PR created before the first import silently, whatever its state", () => {
    const events = diffPr(undefined, pr({ state: "merged", requestedReviewers: ["lead"] }), {
      importedBefore: LATER,
    });
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["imported"]);
  });
});

describe("diffPr: changes", () => {
  it("emits nothing when nothing changed", () => {
    expect(diffPr(pr(), pr())).toEqual([]);
  });

  it("emits review.submitted once per new review, skipping pending ones, with the viewer", () => {
    const review = (id: string, state: "approved" | "pending" | "changes_requested") => ({
      id,
      author: "lead",
      authorAssociation: "collaborator" as const,
      state,
      body: "",
      submittedAt: LATER,
      url: null,
    });
    const before = pr({ reviews: [review("r1", "approved")] });
    const after = pr({
      reviews: [
        review("r1", "approved"),
        review("r2", "pending"),
        review("r3", "changes_requested"),
      ],
    });
    const events = diffPr(before, after, { viewer: "codeden-bot" });
    const submitted = events.filter((e) => e.type === "review.submitted");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.payload).toMatchObject({ review: { id: "r3" }, viewer: "codeden-bot" });
  });

  it("reports a review seen pending once it is submitted under the same id", () => {
    const draft = {
      id: "r2",
      author: "owner",
      authorAssociation: "owner" as const,
      state: "pending" as const,
      body: "",
      submittedAt: null,
      url: null,
    };
    const pendingSeen = pr({ reviews: [draft] });
    const submitted = pr({ reviews: [{ ...draft, state: "approved", submittedAt: LATER }] });
    const events = diffPr(pendingSeen, submitted, { viewer: "owner" });
    expect(types(events)).toEqual(["review.submitted"]);
    expect(payloadOf(events, "review.submitted")?.review).toMatchObject({
      id: "r2",
      state: "approved",
    });
    // Once seen submitted, it is never reported again.
    expect(diffPr(submitted, submitted)).toEqual([]);
  });

  it("carries a null viewer when the sync didn't know it", () => {
    const events = diffPr(
      pr(),
      pr({
        reviews: [
          {
            id: "r1",
            author: "lead",
            authorAssociation: "member",
            state: "commented",
            body: "",
            submittedAt: LATER,
            url: null,
          },
        ],
      }),
    );
    expect(payloadOf(events, "review.submitted")?.viewer).toBeNull();
  });

  it("emits pr.checks_passed or pr.checks_failed when the outcome changes, instead of an update", () => {
    const passed = diffPr(pr(), pr({ checks: { ...pr().checks, state: "success" } }));
    expect(types(passed)).toEqual(["pr.checks_passed"]);
    const failed = diffPr(pr(), pr({ checks: { ...pr().checks, state: "failure" } }));
    expect(types(failed)).toEqual(["pr.checks_failed"]);
  });

  it("judges CI again on a new head, even with the same outcome", () => {
    const green = pr({ checks: { ...pr().checks, state: "success" } });
    const events = diffPr(green, { ...green, headSha: "b".repeat(40) });
    expect(types(events)).toEqual(["pr.checks_passed", "pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["headSha"]);
  });

  it("reports checks that went to pending or none as an update", () => {
    const green = pr({ checks: { ...pr().checks, state: "success" } });
    const events = diffPr(green, pr());
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["checks"]);
  });

  it("emits pr.merged or pr.closed once, on the transition", () => {
    const merged = pr({ state: "merged", mergedAt: LATER });
    expect(types(diffPr(pr(), merged))).toEqual(["pr.merged"]);
    // Already merged: nothing again.
    expect(diffPr(merged, merged)).toEqual([]);
    const closed = pr({ state: "closed", closedAt: LATER });
    expect(types(diffPr(pr(), closed))).toEqual(["pr.closed"]);
    expect(diffPr(closed, closed)).toEqual([]);
  });

  it("reports a closed PR that GitHub then merged as merged", () => {
    const closed = pr({ state: "closed", closedAt: LATER });
    expect(types(diffPr(closed, pr({ state: "merged", mergedAt: LATER })))).toEqual(["pr.merged"]);
  });

  it("reports a reopened PR as an update of its state", () => {
    const events = diffPr(pr({ state: "closed", closedAt: LATER }), pr());
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["state"]);
  });

  it("asks for added reviewers alone, without also calling it an update", () => {
    const events = diffPr(
      pr({ requestedReviewers: ["a"] }),
      pr({ requestedReviewers: ["a", "b"] }),
    );
    expect(types(events)).toEqual(["pr.review_requested"]);
    expect(payloadOf(events, "pr.review_requested")?.reviewers).toEqual(["b"]);
  });

  it("reports a removed review request as an update", () => {
    const events = diffPr(
      pr({ requestedReviewers: ["a", "b"] }),
      pr({ requestedReviewers: ["a"] }),
    );
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["requestedReviewers"]);
  });

  it("reports a swapped reviewer as both a request and an update", () => {
    const events = diffPr(pr({ requestedReviewers: ["a"] }), pr({ requestedReviewers: ["b"] }));
    expect(types(events)).toEqual(["pr.review_requested", "pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["requestedReviewers"]);
  });

  it("treats every reviewer as known on a row synced before requests were tracked", () => {
    const untracked = pr();
    delete untracked.requestedReviewers;
    const events = diffPr(untracked, pr({ requestedReviewers: ["a", "b"] }));
    // No request event: only the row is brought up to date, now that it tracks them.
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["details"]);
  });

  it("names every changed field in one update", () => {
    const events = diffPr(
      pr(),
      pr({ title: "Fix the crash on macOS", mergeable: "conflicting", linkedIssues: [7, 8] }),
    );
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual([
      "title",
      "mergeable",
      "linkedIssues",
    ]);
  });

  it("keeps the projection current when only incidental fields changed", () => {
    const events = diffPr(pr(), pr({ commits: [{ sha: "c".repeat(40), message: "wip" }] }));
    expect(types(events)).toEqual(["pr.updated"]);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["details"]);
  });

  it("carries the latest row on every event", () => {
    const next = pr({
      state: "merged",
      mergedAt: LATER,
      checks: { ...pr().checks, state: "success" },
      title: "Renamed",
    });
    const events = diffPr(pr(), next);
    expect(types(events)).toEqual(["pr.checks_passed", "pr.merged", "pr.updated"]);
    for (const event of events) expect((event.payload as { pr: GithubPr }).pr).toBe(next);
    expect(payloadOf(events, "pr.updated")?.changes).toEqual(["title"]);
  });
});
