import { describe, expect, it } from "vitest";
import { folderKey } from "../src/services/sessions/repo";

describe("folderKey", () => {
  it("compares a folder with forward slashes, no trailing slash and ASCII lower case", () => {
    expect(folderKey("C:\\Code\\App\\")).toBe("c:/code/app");
    expect(folderKey("/home/me/App///")).toBe("/home/me/app");
    expect(folderKey("//server//share/")).toBe("//server//share");
    expect(folderKey("/")).toBe("");
    expect(folderKey("")).toBe("");
  });

  it("reads a long path in one pass", { timeout: 1_000 }, () => {
    const long = `${"/".repeat(40_000)}x`;
    expect(folderKey(`${long}/`)).toBe(long);
  });
});
