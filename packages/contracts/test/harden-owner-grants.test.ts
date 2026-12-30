import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  OWNER_GRANT_COVER_LABELS,
  type OwnerGrant,
  OwnerGrantCover,
  ownerGrantLive,
  UserInput,
} from "../src";

const grant: OwnerGrant = {
  id: "g1",
  holder: { role: "pm", projectId: "p1" },
  projectIds: ["p1"],
  quote: "fix the login and release it",
  askedFor: { sessionId: "s1", itemId: "m1", at: "2026-12-30T10:00:00.000Z" },
  purpose: "Fix the login and release",
  covers: ["merge", "release"],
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

  it("keeps where a message was written with it", () => {
    const input = { text: "go", attachments: [], fromThisComputer: true };
    expect(UserInput.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
  });
});
