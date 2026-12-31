import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  OWNER_GRANT_COVER_LABELS,
  type OwnerGrant,
  OwnerGrantCover,
  type OwnerRelease,
  ownerGrantLive,
  releaseAskedBy,
  UserInput,
  VerificationModeChange,
  VerificationOverride,
} from "../src";

const grant: OwnerGrant = {
  id: "g1",
  holder: { role: "pm", projectId: "p1" },
  projectIds: ["p1"],
  quote: "fix the login and release it",
  askedFor: { sessionId: "s1", itemId: "m1", at: "2026-12-30T10:00:00.000Z" },
  purpose: "Fix the login and release",
  covers: ["merge", "release"],
  named: { modes: ["software_factory"], dailyBudgetUsd: 20, pullRequests: [12], leftOut: [13] },
  parentId: null,
  thisComputer: true,
  createdAt: "2026-12-30T10:00:00.000Z",
  expiresAt: "2027-01-06T10:00:00.000Z",
  endedAt: null,
  endedBy: null,
};

describe("owner grants", () => {
  it("round-trips through its two events", () => {
    const base = { seq: 1, ts: "2026-12-30T10:00:00.000Z", sessionId: null };
    for (const event of [
      { ...base, type: "owner.grant.created", payload: { grant } },
      {
        ...base,
        type: "owner.grant.ended",
        payload: { grantIds: ["g1"], endedAt: base.ts, endedBy: "user" },
      },
    ]) {
      expect(EventEnvelope.parse(JSON.parse(JSON.stringify(event)))).toEqual(event);
    }
  });

  it("keeps who asked for a release, and finds it for a tag", () => {
    const askedBy = { role: "pm", sessionId: "s1", grantId: "g1", quote: grant.quote } as const;
    const release = (id: string, at: string, tag: string | null = null): OwnerRelease => ({
      id,
      projectId: "p1",
      tag,
      releaseSessionId: null,
      askedBy,
      at,
    });
    const first = release("r1", "2026-12-30T10:00:00.000Z");
    const event = {
      seq: 1,
      ts: first.at,
      sessionId: null,
      type: "owner.release.started",
      payload: { release: first },
    };
    expect(EventEnvelope.parse(JSON.parse(JSON.stringify(event)))).toEqual(event);

    const v1 = { tag: "v1", taggedAt: "2026-12-30T12:00:00.000Z" };
    expect(releaseAskedBy(v1, [first])?.id).toBe("r1");
    const named = release("r2", "2026-12-28T10:00:00.000Z", "v1");
    expect(releaseAskedBy(v1, [first, named])?.id).toBe("r2");
    // Another tag's, too old, made after the tag, or already another release's.
    expect(releaseAskedBy(v1, [release("r3", first.at, "v0")])).toBeNull();
    expect(releaseAskedBy(v1, [release("r4", "2026-12-29T11:00:00.000Z")])).toBeNull();
    expect(releaseAskedBy(v1, [release("r5", "2026-12-30T13:00:00.000Z")])).toBeNull();
    expect(releaseAskedBy(v1, [first], ["2026-12-30T11:00:00.000Z"])).toBeNull();
  });

  it("is an optional part of verification's override and mode change", () => {
    const through = { role: "pm", sessionId: "s1", grantId: null, quote: "Merge it" } as const;
    const mode = { mode: false, by: "person" } as const;
    const override = {
      id: "o1",
      projectId: "p1",
      origin: "verification",
      prNumber: 1,
      headSha: "a".repeat(40),
      kind: "merged_unverified",
      checks: ["review"],
      reason: "The reviewer never answered",
      at: "2026-12-30T10:00:00.000Z",
    } as const;
    expect(VerificationModeChange.parse(mode)).toEqual(mode);
    expect(VerificationModeChange.parse({ ...mode, through })).toEqual({ ...mode, through });
    expect(VerificationOverride.parse(override)).toEqual(override);
    expect(VerificationOverride.parse({ ...override, through })).toEqual({ ...override, through });
  });

  it("is live until it ends or its time is over", () => {
    const at = Date.parse("2026-12-31T00:00:00.000Z");
    expect(ownerGrantLive(grant, at)).toBe(true);
    expect(ownerGrantLive({ ...grant, endedAt: grant.createdAt }, at)).toBe(false);
    expect(ownerGrantLive(grant, Date.parse(grant.expiresAt))).toBe(false);
  });

  it("names every cover", () => {
    expect(Object.keys(OWNER_GRANT_COVER_LABELS).sort()).toEqual(
      [...OwnerGrantCover.options].sort(),
    );
  });

  it("has trusted authors and Full access as covers of their own", () => {
    const covers = ["trusted_authors", "full_access"];
    const event = {
      seq: 1,
      ts: grant.createdAt,
      sessionId: null,
      type: "owner.grant.created",
      payload: { grant: { ...grant, covers } },
    };
    expect(EventEnvelope.parse(JSON.parse(JSON.stringify(event)))).toEqual(event);
  });

  it("keeps where and when a message was written with it", () => {
    const input = {
      text: "go",
      attachments: [],
      fromThisComputer: true,
      sentAt: "2026-12-30T10:00:00.000Z",
    };
    expect(UserInput.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
  });
});
