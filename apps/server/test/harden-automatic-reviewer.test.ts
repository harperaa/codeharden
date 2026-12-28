import { describe, expect, it } from "vitest";
import { hardenAutomaticReviewer } from "../src/harden/automatic-reviewer";

/** A reviewer left on Automatic runs on another provider than the builder's when one can work. */

const ORDER = ["codex", "claude"];
const ABSENT = new Set(["not installed", "turned off in Settings"]);

function pick(author: string | null, available: string[], out: Record<string, string> = {}) {
  return hardenAutomaticReviewer(
    {
      author: { provider: author },
      available,
      unavailable: Object.entries(out).map(([provider, reason]) => ({
        provider,
        reason,
        until: null,
      })),
    },
    ORDER,
    ({ reason }) => ABSENT.has(reason),
  );
}

describe("the automatic reviewer", () => {
  it("is another provider than the builder's while one is available", () => {
    expect(pick("claude", ["claude", "codex"])).toEqual({ on: "codex" });
    expect(pick("codex", ["claude", "codex"])).toEqual({ on: "claude" });
    expect(pick("claude", ["opencode", "claude"])).toEqual({ on: "opencode" });
    // The usual ones first, whatever order the providers are listed in.
    expect(pick("opencode", ["cursor", "opencode", "claude"])).toEqual({ on: "claude" });
    // Also while the builder's own can't work, or isn't known.
    expect(pick("claude", ["codex"], { claude: "at its usage limit" })).toEqual({ on: "codex" });
    expect(pick(null, ["claude", "codex"])).toEqual({ on: "codex" });
  });

  it("leaves it to the fallback while the only other provider can't work", () => {
    expect(pick("claude", ["claude"], { codex: "at its usage limit" })).toEqual({
      instead_of: "codex",
    });
  });

  it("is the builder's own when there is no other provider", () => {
    expect(pick("claude", ["claude"])).toBeNull();
    // Not installed or turned off: nothing waits for those.
    expect(
      pick("claude", ["claude"], { codex: "not installed", cursor: "turned off in Settings" }),
    ).toBeNull();
    // Only the builder's own is out, which isn't another provider.
    expect(pick("claude", [], { claude: "at its usage limit" })).toBeNull();
  });
});
