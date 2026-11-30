import { describe, expect, it } from "vitest";
import {
  HARDEN_SECURITY_HOLD_MAX_CHANGES,
  HardenCommitId,
  HardenGitPushCommand,
  HardenGitPushResult,
  HardenSandboxRunnerCommandResults,
  HardenSecurityHold,
  HardenSecurityHolds,
} from "../src";

/**
 * The fixes' review, F1 and F2: a security hold and the holds view round-trip; the push names the
 * commit it sets the branch to, and only a full commit id is one.
 */

const hold = {
  sessionId: "11111111-2222-4333-8444-555555555555",
  projectId: "p1",
  repo: "acme/app",
  reason: "refs_changed",
  check: "after",
  changes: [{ ref: "refs/notes/commits", before: null, after: "a".repeat(40) }],
  moreChanges: 3,
  detail: null,
  stopped: ["its running turn was interrupted"],
  raisedAt: "2026-11-29T10:00:00.000Z",
} as const;

describe("security holds (F1)", () => {
  it("a hold and the view round-trip", () => {
    expect(HardenSecurityHold.parse(JSON.parse(JSON.stringify(hold)))).toEqual(hold);
    const view = { holds: [hold], unreadable: true, remote: false };
    expect(HardenSecurityHolds.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);
    // The ref watch's record (the verification, N1); an older server leaves it out.
    const refs = { ...view, unreadable: false, refWatchUnreadable: true };
    expect(HardenSecurityHolds.parse(JSON.parse(JSON.stringify(refs)))).toEqual(refs);
    expect(HardenSecurityHolds.parse(view).refWatchUnreadable).toBeUndefined();
  });

  it("refuses an unknown reason, a negative count and too many listed changes", () => {
    expect(HardenSecurityHold.safeParse({ ...hold, reason: "other" }).success).toBe(false);
    expect(HardenSecurityHold.safeParse({ ...hold, moreChanges: -1 }).success).toBe(false);
    const many = Array.from({ length: HARDEN_SECURITY_HOLD_MAX_CHANGES + 1 }, (_, i) => ({
      ref: `refs/tags/t${i}`,
      before: null,
      after: "b".repeat(40),
    }));
    expect(HardenSecurityHold.safeParse({ ...hold, changes: many }).success).toBe(false);
  });
});

describe("the push names its commit (F2)", () => {
  const push = {
    name: "harden.git.push",
    cwd: "/w",
    url: "https://github.com/acme/app.git",
    branch: "codeden/s1",
  };

  it("a SHA-1 or SHA-256 id round-trips, in the command and the inspection", () => {
    for (const commit of ["a".repeat(40), "b".repeat(64)]) {
      expect(HardenGitPushCommand.parse({ ...push, commit }).commit).toBe(commit);
    }
    const inspected = HardenSandboxRunnerCommandResults["harden.git.inspect"].parse({
      config: [],
      hooks: [],
      truncated: false,
      pushBytes: 10,
      commit: "c".repeat(40),
    });
    expect(inspected.commit).toBe("c".repeat(40));
    // The push's result keeps upstream's `git.push` shape.
    expect(HardenGitPushResult.parse({ remote: "origin", branch: "x" })).toEqual({
      remote: "origin",
      branch: "x",
    });
  });

  it("anything but a full lower-case id is refused", () => {
    for (const bad of [
      "HEAD",
      "main",
      "-f",
      "a".repeat(39),
      "A".repeat(40),
      `${"a".repeat(40)}^`,
    ]) {
      expect(HardenCommitId.safeParse(bad).success).toBe(false);
    }
  });
});
