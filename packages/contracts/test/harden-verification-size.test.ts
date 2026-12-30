import { describe, expect, it } from "vitest";
import {
  AllowLargePullRequestInput,
  VERIFICATION_SIZE_REASON_MAX,
  VerificationRecord,
  VerificationSizeAllowance,
} from "../src/index";

/** A project manager's allowance for one pull request over the size limit. */

const at = "2026-12-30T10:00:00.000Z";
const forSession = {
  id: "s1",
  projectId: "p1",
  prNumber: null,
  sessionId: "session-1",
  reason: "It can't be split",
  allowedBy: "pm-1",
  carriedFrom: null,
  at,
};
const taken = { ...forSession, id: "s2", prNumber: 7, carriedFrom: "s1" };

describe("size allowances", () => {
  it("round-trip as records, for a session and for a pull request", () => {
    for (const payload of [forSession, taken, { ...taken, sessionId: null, carriedFrom: null }]) {
      const record = { seq: 1, at, projectId: "p1", kind: "size.allowed", payload };
      const parsed = VerificationRecord.parse(record);
      expect(VerificationRecord.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(record);
    }
  });

  it("name a pull request or a session, a reason and who allowed it", () => {
    const bad = (change: object) =>
      VerificationSizeAllowance.safeParse({ ...forSession, ...change }).success;
    expect(bad({ sessionId: null })).toBe(false);
    expect(bad({ carriedFrom: "s0" })).toBe(false);
    expect(bad({ reason: "" })).toBe(false);
    expect(bad({ allowedBy: "" })).toBe(false);
  });

  it("are asked for by number or by session, with a reason", () => {
    const ok = (input: object) => AllowLargePullRequestInput.safeParse(input).success;
    expect(ok({ number: 7, reason: "x" })).toBe(true);
    expect(ok({ sessionId: "session-1", reason: "x" })).toBe(true);
    expect(ok({ reason: "x" })).toBe(false);
    expect(ok({ number: 7, sessionId: "session-1", reason: "x" })).toBe(false);
    expect(ok({ number: 7, reason: "  " })).toBe(false);
    expect(ok({ number: 7, reason: "x".repeat(VERIFICATION_SIZE_REASON_MAX + 1) })).toBe(false);
  });
});
