import { describe, expect, it } from "vitest";
import { ChecksAsked, WakeOnChecksInput } from "../src";

describe("waking a session when its checks finish", () => {
  it("round-trips who asked, and refuses anyone else", () => {
    const asked = ChecksAsked.parse({ "12": "session", "13": "pm" });
    expect(ChecksAsked.parse(JSON.parse(JSON.stringify(asked)))).toEqual(asked);
    expect(ChecksAsked.safeParse({ "12": "user" }).success).toBe(false);
  });

  it("takes a session or none", () => {
    expect(WakeOnChecksInput.parse({})).toEqual({});
    expect(WakeOnChecksInput.parse({ sessionId: "s-1" })).toEqual({ sessionId: "s-1" });
    expect(WakeOnChecksInput.safeParse({ sessionId: "" }).success).toBe(false);
  });
});
