import { describe, expect, it } from "vitest";
import { TranscriptSearchQuery } from "../src";

describe("transcript search query", () => {
  it("round-trips a session, and parses a query without one as before", () => {
    const query = { q: "webhook", sessionId: "s1", includeArchived: true, limit: 20 };
    const parsed = TranscriptSearchQuery.parse(query);
    expect(parsed).toEqual(query);
    expect(TranscriptSearchQuery.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);

    const without = TranscriptSearchQuery.parse({ q: "webhook" });
    expect(without).toEqual({ q: "webhook", includeArchived: true, limit: 20 });
    expect("sessionId" in without).toBe(false);
  });

  it("refuses an empty session id instead of searching every session", () => {
    expect(TranscriptSearchQuery.safeParse({ q: "webhook", sessionId: "" }).success).toBe(false);
  });
});
