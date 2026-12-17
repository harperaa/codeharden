import { describe, expect, it } from "vitest";
import { badgeCount } from "@/lib/attention/badge-count";

describe("badgeCount", () => {
  it("sends nothing before the snapshot loaded, so the main process's count stays", () => {
    expect(badgeCount(undefined)).toBeNull();
  });

  it("counts the open inbox items once it loaded, 0 included", () => {
    expect(badgeCount({ inbox: [] })).toBe(0);
    expect(
      badgeCount({ inbox: [{ status: "open" }, { status: "dismissed" }, { status: "open" }] }),
    ).toBe(2);
  });
});
