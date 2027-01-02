import { describe, expect, it } from "vitest";
import { select } from "../src/acp/approvals";
import { hardenPolicyReject } from "../src/harden/acp-permission";
import { hardenAcpReadOnlyShell } from "../src/harden/acp-read-only-shell";

const OPTIONS = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "reject-once", kind: "reject_once" },
];

describe("ACP policy denial reason", () => {
  it("puts the policy reason on a reject, and leaves a user reject without one", () => {
    const denied = hardenPolicyReject(
      OPTIONS,
      select,
      "This session is read-only: git pull may change the repository.",
    );
    expect(denied).toEqual({
      outcome: { outcome: "selected", optionId: "reject-once" },
      _meta: { reason: "This session is read-only: git pull may change the repository." },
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
});

describe("ACP read-only shell", () => {
  it("is POSIX off Windows, and unknown on Windows", () => {
    expect(hardenAcpReadOnlyShell("darwin")).toBe("posix");
    expect(hardenAcpReadOnlyShell("linux")).toBe("posix");
    expect(hardenAcpReadOnlyShell("win32")).toBe("any");
  });
});
