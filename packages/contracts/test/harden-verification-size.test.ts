import { describe, expect, it } from "vitest";
import {
  AllowLargePullRequestInput,
  VERIFICATION_SIZE_REASON_MAX,
  VerificationAllowSizeRequest,
  VerificationAllowSizeResult,
  VerificationRecord,
  VerificationSizeAllowance,
} from "../src/index";

/** An allowance for one pull request over the size limit. */

const at = "2026-12-30T10:00:00.000Z";
const forSession = {
  id: "s1",
  projectId: "p1",
  prNumber: null,
  sessionId: "session-1",
  reason: "It can't be split",
  allowedBy: { kind: "pm", sessionId: "pm-1" },
  measured: { lines: 5421, files: 48 },
  ceiling: { lines: 6506, files: 58 },
  carriedFrom: null,
  at,
};
const taken = { ...forSession, id: "s2", prNumber: 7, carriedFrom: "s1" };
const byOwner = {
  ...taken,
  sessionId: null,
  carriedFrom: null,
  allowedBy: { kind: "person", sessionId: null },
};

describe("size allowances", () => {
  it("round-trip as records, for a session and for a pull request", () => {
    for (const payload of [forSession, taken, byOwner]) {
      const record = { seq: 1, at, projectId: "p1", kind: "size.allowed", payload };
      const parsed = VerificationRecord.parse(record);
      expect(VerificationRecord.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(record);
    }
  });

  it("name a pull request or a session, a reason, a ceiling and who allowed it", () => {
    const ok = (change: object) =>
      VerificationSizeAllowance.safeParse({ ...forSession, ...change }).success;
    expect(ok({})).toBe(true);
    expect(ok({ sessionId: null })).toBe(false);
    expect(ok({ carriedFrom: "s0" })).toBe(false);
    expect(ok({ reason: "" })).toBe(false);
    expect(ok({ ceiling: undefined })).toBe(false);
    // A session names itself, a person has none, and an agent is never one of them.
    expect(ok({ allowedBy: { kind: "pm", sessionId: null } })).toBe(false);
    expect(ok({ allowedBy: { kind: "person", sessionId: "pm-1" } })).toBe(false);
    expect(ok({ allowedBy: { kind: "agent", sessionId: "a-1" } })).toBe(false);
  });

  it("are asked for by number or by session, with a reason", () => {
    const ok = (input: object) => AllowLargePullRequestInput.safeParse(input).success;
    expect(ok({ number: 7, reason: "x" })).toBe(true);
    expect(ok({ projectId: "p1", sessionId: "session-1", reason: "x" })).toBe(true);
    expect(ok({ reason: "x" })).toBe(false);
    expect(ok({ number: 7, sessionId: "session-1", reason: "x" })).toBe(false);
    expect(ok({ number: 7, reason: "  " })).toBe(false);
    expect(ok({ number: 7, reason: "x".repeat(VERIFICATION_SIZE_REASON_MAX + 1) })).toBe(false);
  });

  it("are asked for by the owner with a reason only", () => {
    expect(VerificationAllowSizeRequest.parse({ reason: " x " })).toEqual({ reason: "x" });
    expect(VerificationAllowSizeRequest.safeParse({ reason: "" }).success).toBe(false);
    expect(VerificationAllowSizeRequest.safeParse({ reason: "x", by: "pm" }).success).toBe(false);
    expect(VerificationAllowSizeResult.parse({ text: "Recorded" })).toEqual({ text: "Recorded" });
  });
});
