import { describe, expect, it } from "vitest";
import { pathIsInside } from "../src/process/inside";

describe("the path form process paths are compared in", () => {
  it("ignores trailing slashes and keeps the ones inside", () => {
    expect(pathIsInside("/wt/abcd//", "/wt/abcd", false)).toBe(true);
    expect(pathIsInside("/wt/abcd", "/wt/abcd///", false)).toBe(true);
    expect(pathIsInside("C:\\wt\\abcd\\", "c:/WT/abcd/x.exe", true)).toBe(true);
    expect(pathIsInside("/wt/abcd", "/wt//abcd/x", false)).toBe(false);
    expect(pathIsInside("/", "/wt/abcd", false)).toBe(false);
  });

  it("reads a long path in one pass", { timeout: 1_000 }, () => {
    const long = `${"/".repeat(40_000)}x`;
    expect(pathIsInside("/wt/abcd", long, false)).toBe(false);
    expect(pathIsInside(long, `${long}/y`, false)).toBe(true);
  });
});
