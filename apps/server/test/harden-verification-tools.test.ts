import { describe, expect, it } from "vitest";
import { hardenVerificationTools } from "../src/harden/verification/tools";
import { allTools } from "../src/mcp/tools";

/**
 * Verification's MCP tools (`docs/codeharden-verification-design.md` §4): the PM's three and the
 * reviewer's one, in `allTools` through call site 2. No tool changes the mode: only a person does,
 * through the settings route on this computer.
 */
describe("verification's MCP tools", () => {
  it("are the PM's verify, get and allow, and the reviewer's submit, all listed", () => {
    expect(hardenVerificationTools.map((t) => t.name)).toEqual([
      "verify_pull_request",
      "get_verification",
      "allow_large_pull_request",
      "verification_submit_review",
    ]);
    for (const tool of hardenVerificationTools) expect(allTools).toContain(tool);
    // Never an agent's: nobody allows the size of their own work.
    expect(hardenVerificationTools.map((t) => t.roles)).toEqual([
      ["pm"],
      ["pm"],
      ["orchestrator", "pm"],
      ["agent"],
    ]);
  });

  it("include none that sets the mode or any verification setting", () => {
    const names = allTools.map((t) => t.name);
    expect(names.filter((n) => /verif/.test(n) && /mode|setting/.test(n))).toEqual([]);
    // No tool's input takes the mode or the confirmed outside review tools.
    for (const tool of allTools) {
      const shape = (tool.input as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      expect(Object.keys(shape)).not.toContain("outsideReviewers");
    }
    for (const tool of hardenVerificationTools) {
      const shape = (tool.input as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      expect(Object.keys(shape)).not.toContain("mode");
    }
  });
});
