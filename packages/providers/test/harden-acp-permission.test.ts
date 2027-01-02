import { describe, expect, it } from "vitest";
import { select } from "../src/acp/approvals";
import type { AcpPermissionResult } from "../src/acp/protocol";
import { hardenPolicyReject, policyDenialFollowUp } from "../src/harden/acp-permission";
import { hardenAcpReadOnlyShell } from "../src/harden/acp-read-only-shell";

const OPTIONS = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "reject-once", kind: "reject_once" },
];

const READ_ONLY = "This session is read-only: git pull may change the repository.";

/**
 * Cursor CLI 2026.11.17's ACP permission handler, from the installed CLI: it reads `outcome`
 * and `optionId` only. A reject is `User rejected`. A thrown JSON-RPC error is a plain object,
 * so the catch reports `Request failed`. `_meta` is ignored.
 */
function cursorCli20261117Reason(
  answer: AcpPermissionResult,
  thrown?: unknown,
): string | undefined {
  if (thrown !== undefined) {
    return thrown instanceof Error ? thrown.message : "Request failed";
  }
  if (answer.outcome.outcome === "cancelled") return "Cancelled";
  if (answer.outcome.outcome === "selected") {
    const id = answer.outcome.optionId;
    if (id === "allow-once" || id === "allow-always") return undefined;
    return "User rejected";
  }
  return "Unknown response";
}

describe("ACP policy denial reason", () => {
  it("puts the policy reason on a reject, and leaves a user reject without one", () => {
    const denied = hardenPolicyReject(OPTIONS, select, READ_ONLY);
    expect(denied).toEqual({
      outcome: { outcome: "selected", optionId: "reject-once" },
      _meta: { reason: READ_ONLY },
    });
    expect(select(OPTIONS, "reject")).toEqual({
      outcome: { outcome: "selected", optionId: "reject-once" },
    });
  });

  it("still cancels when the agent offered no reject option", () => {
    expect(hardenPolicyReject([], select, "This session is read-only.")).toEqual({
      outcome: { outcome: "cancelled" },
      _meta: { reason: "This session is read-only." },
    });
  });

  it("Cursor CLI 2026.11.17 still reports a reject as User rejected, so the follow-up carries the reason", () => {
    const denied = hardenPolicyReject(OPTIONS, select, READ_ONLY);
    expect(cursorCli20261117Reason(denied)).toBe("User rejected");
    expect(cursorCli20261117Reason(select(OPTIONS, "reject"))).toBe("User rejected");
    expect(cursorCli20261117Reason(denied, { code: -32000, message: READ_ONLY })).toBe(
      "Request failed",
    );
    const followUp = policyDenialFollowUp([READ_ONLY]);
    expect(followUp).toContain(READ_ONLY);
    expect(followUp).toContain("policy denial, not a user reject");
    expect(followUp).not.toContain("User rejected");
  });
});

describe("ACP read-only shell", () => {
  it("is POSIX off Windows, and unknown on Windows", () => {
    expect(hardenAcpReadOnlyShell("darwin")).toBe("posix");
    expect(hardenAcpReadOnlyShell("linux")).toBe("posix");
    expect(hardenAcpReadOnlyShell("win32")).toBe("any");
  });
});
