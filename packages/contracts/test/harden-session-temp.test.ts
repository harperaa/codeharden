import { describe, expect, it } from "vitest";
import { SessionOptions } from "../src/provider";

/** CodeHarden: the session's own temp folder (`SessionOptions.hardenTempDir`, #235). */
describe("SessionOptions.hardenTempDir", () => {
  const base = { sessionId: "s1", role: "agent", cwd: "/w/s1", autonomy: "auto" } as const;

  it("is absent unless given, and round-trips", () => {
    expect(SessionOptions.parse(base).hardenTempDir).toBeUndefined();
    const parsed = SessionOptions.parse({ ...base, hardenTempDir: "/w/s1/.tmp" });
    expect(parsed.hardenTempDir).toBe("/w/s1/.tmp");
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("refuses an empty folder", () => {
    expect(SessionOptions.safeParse({ ...base, hardenTempDir: "" }).success).toBe(false);
  });
});
