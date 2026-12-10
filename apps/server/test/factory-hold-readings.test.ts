import type {
  FactoryHold,
  FactoryItem,
  FactoryItemStage,
  FactoryLoop,
  GithubIssue,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { FactoryContext } from "../src/services/factory/context";
import { heldIssues, issueHeld, itemHeld, settleHolds } from "../src/services/factory/hold";

// The pure readings of the hold label, over a context that only answers the synced issues.

const P = "p1";

function issue(number: number, labels: string[] = [], state = "open"): GithubIssue {
  return {
    number,
    state,
    labels,
    title: `Issue ${number}`,
    url: `https://github.com/acme/widgets/issues/${number}`,
  } as unknown as GithubIssue;
}

function ctxWith(issues: GithubIssue[]): FactoryContext {
  return {
    github: {
      issue: (_projectId: string, number: number) => issues.find((i) => i.number === number),
      openIssues: (_projectId: string) => issues.filter((i) => i.state === "open"),
    },
  } as unknown as FactoryContext;
}

function item(
  id: string,
  issueNumber: number | null,
  stage: FactoryItemStage,
  source = "issue",
): FactoryItem {
  return {
    id,
    projectId: P,
    stage,
    source,
    issue: issueNumber === null ? null : { number: issueNumber },
  } as unknown as FactoryItem;
}

function loopWith(holds: FactoryHold[]): FactoryLoop {
  return { holds } as unknown as FactoryLoop;
}

function hold(issueNumber: number, by: FactoryHold["by"] = "user"): FactoryHold {
  return { issueNumber, reason: "wait", by, at: "2026-12-10T10:00:00.000Z" };
}

describe("issueHeld", () => {
  it("is true only for an open issue with the exact hold label", () => {
    expect(issueHeld(issue(1, ["factory:hold"]))).toBe(true);
    expect(issueHeld(issue(1, ["bug", "factory:hold"]))).toBe(true);
    expect(issueHeld(issue(1, ["factory:hold"], "closed"))).toBe(false);
    expect(issueHeld(issue(1, ["bug"]))).toBe(false);
    expect(issueHeld(issue(1, []))).toBe(false);
  });

  it("matches the label as written: another case is not the hold", () => {
    expect(issueHeld(issue(1, ["Factory:Hold"]))).toBe(false);
    expect(issueHeld(issue(1, ["FACTORY:HOLD"]))).toBe(false);
    expect(issueHeld(issue(1, ["factory:hold "]))).toBe(false);
  });

  it("is false for an unknown issue", () => {
    expect(issueHeld(null)).toBe(false);
    expect(issueHeld(undefined)).toBe(false);
  });
});

describe("itemHeld", () => {
  const ctx = ctxWith([
    issue(1, ["factory:hold"]),
    issue(2, []),
    issue(3, ["factory:hold"], "closed"),
  ]);

  it("follows the item's own issue", () => {
    expect(itemHeld(ctx, item("a", 1, "backlog"))).toBe(true);
    expect(itemHeld(ctx, item("b", 2, "backlog"))).toBe(false);
    expect(itemHeld(ctx, item("c", 3, "backlog"))).toBe(false);
    expect(itemHeld(ctx, item("d", 99, "backlog"))).toBe(false);
  });

  it("is false for an item without an issue and for an automatic revert", () => {
    expect(itemHeld(ctx, item("e", null, "backlog"))).toBe(false);
    expect(itemHeld(ctx, item("f", 1, "backlog", "revert"))).toBe(false);
  });
});

describe("settleHolds", () => {
  it("keeps the same loop while every record is still held", () => {
    const ctx = ctxWith([issue(1, ["factory:hold"]), issue(2, ["factory:hold"])]);
    const loop = loopWith([hold(1), hold(2)]);
    expect(settleHolds(ctx, P, loop)).toBe(loop);
  });

  it("drops records whose label was removed, whose issue closed or is unknown", () => {
    const ctx = ctxWith([
      issue(1, ["factory:hold"]),
      issue(2, []),
      issue(3, ["factory:hold"], "closed"),
    ]);
    const loop = loopWith([hold(1), hold(2), hold(3), hold(4)]);
    const settled = settleHolds(ctx, P, loop);
    expect(settled.holds.map((h) => h.issueNumber)).toEqual([1]);
    expect(loop.holds).toHaveLength(4);
  });
});

describe("heldIssues", () => {
  const never = () => false;

  it("lists held issues with a waiting item, oldest first, with the hold's record", () => {
    const ctx = ctxWith([issue(7, ["factory:hold"]), issue(3, ["factory:hold"])]);
    const items = [item("i7", 7, "candidate"), item("i3", 3, "backlog")];
    const listed = heldIssues(ctx, P, loopWith([hold(3, "pm")]), items, never);
    expect(listed.map((h) => h.issue.number)).toEqual([3, 7]);
    expect(listed[0]).toMatchObject({
      itemId: "i3",
      reason: "wait",
      by: "pm",
      since: "2026-12-10T10:00:00.000Z",
    });
    expect(listed[1]).toMatchObject({ itemId: "i7", reason: null, by: null, since: null });
  });

  it("leaves out a held issue whose work is in flight or done (a hold placed mid-work)", () => {
    const ctx = ctxWith([issue(1, ["factory:hold"]), issue(2, ["factory:hold"])]);
    const items = [item("b", 1, "building"), item("m", 2, "merged")];
    expect(heldIssues(ctx, P, loopWith([hold(1), hold(2)]), items, () => true)).toEqual([]);
  });

  it("reads the newest item when several are linked to one issue", () => {
    const ctx = ctxWith([issue(1, ["factory:hold"])]);
    const newestWaits = [item("new", 1, "backlog"), item("old", 1, "failed")];
    expect(heldIssues(ctx, P, loopWith([]), newestWaits, never).map((h) => h.itemId)).toEqual([
      "new",
    ]);
    const newestBuilds = [item("new", 1, "building"), item("old", 1, "backlog")];
    expect(heldIssues(ctx, P, loopWith([]), newestBuilds, never)).toEqual([]);
  });

  it("passes over an automatic revert that carries the issue", () => {
    const ctx = ctxWith([issue(1, ["factory:hold"])]);
    const items = [item("rev", 1, "building", "revert"), item("orig", 1, "backlog")];
    expect(heldIssues(ctx, P, loopWith([]), items, never).map((h) => h.itemId)).toEqual(["orig"]);
  });

  it("lists an issue without an item when intake would take it or it was held through CodeDen", () => {
    const ctx = ctxWith([
      issue(1, ["factory:hold"]),
      issue(2, ["factory:hold"]),
      issue(3, ["factory:hold"]),
    ]);
    const takesIn = (i: GithubIssue) => i.number === 1;
    const listed = heldIssues(ctx, P, loopWith([hold(2)]), [], takesIn);
    expect(listed.map((h) => [h.issue.number, h.itemId])).toEqual([
      [1, null],
      [2, null],
    ]);
  });

  it("leaves out issues that aren't held, closed ones included", () => {
    const ctx = ctxWith([issue(1, []), issue(2, ["factory:hold"], "closed")]);
    expect(heldIssues(ctx, P, loopWith([hold(1), hold(2)]), [], () => true)).toEqual([]);
  });
});
