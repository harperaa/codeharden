import { describe, expect, it } from "vitest";
import {
  compareHardenVersions,
  formatHardenReleaseDate,
  HardenReleaseList,
  hardenChangelogPageUrl,
  hardenChangelogUrl,
  hardenVersionOrNull,
  ReleaseNotes,
} from "../src";

const list: HardenReleaseList = {
  entries: [
    { version: "2026.1201.1514", date: "2026-12-01", body: "- fix(desktop): more time" },
    { version: "2026.1201.1417", date: "2026-12-01", body: "### codeharden\n- feat: a thing" },
  ],
  since: "2026.1124.2205",
  more: 0,
  changelogUrl: hardenChangelogPageUrl(),
};

describe("the release list contract", () => {
  it("round-trips the release notes with and without the list", () => {
    const withList: ReleaseNotes = {
      version: "2026.1201.1514",
      body: "x",
      url: "u",
      releases: list,
    };
    expect(ReleaseNotes.parse(JSON.parse(JSON.stringify(withList)))).toEqual(withList);
    const today: ReleaseNotes = { version: "0.7.11", body: null, url: "u" };
    expect(ReleaseNotes.parse(JSON.parse(JSON.stringify(today)))).toEqual(today);
    expect(ReleaseNotes.parse({ ...today, releases: null }).releases).toBeNull();
  });

  it("refuses an empty list, a version that isn't CodeHarden's and a malformed date", () => {
    expect(HardenReleaseList.safeParse({ ...list, entries: [] }).success).toBe(false);
    const bad = (entry: object) =>
      HardenReleaseList.safeParse({ ...list, entries: [{ ...list.entries[0], ...entry }] }).success;
    expect(bad({ version: "0.7.11" })).toBe(false);
    expect(bad({ version: "2026.105.518" })).toBe(false);
    expect(bad({ date: "1 Dec 2026" })).toBe(false);
    expect(bad({ date: null })).toBe(true);
    expect(HardenReleaseList.safeParse({ ...list, more: -1 }).success).toBe(false);
  });
});

describe("CodeHarden version order", () => {
  it("orders by the numbers, same-day releases by their time", () => {
    expect(compareHardenVersions("2026.1201.1417", "2026.1201.1514")).toBeLessThan(0);
    expect(compareHardenVersions("2026.1201.1514", "2026.1124.2205")).toBeGreaterThan(0);
    expect(compareHardenVersions("2026.1201.1514", "2026.1201.1514")).toBe(0);
    expect(compareHardenVersions("2027.0105.0001", "2026.1231.2359")).toBeGreaterThan(0);
  });

  it("reads npm's form and a leading v as the same version", () => {
    expect(compareHardenVersions("2026.105.518", "2026.0105.0518")).toBe(0);
    expect(compareHardenVersions("v2026.0105.0518", "2026.105.517")).toBeGreaterThan(0);
    // npm's 2026.105.9 is 0105.0009, older than 0105.0010 (string order says the opposite).
    expect(compareHardenVersions("2026.105.9", "2026.105.10")).toBeLessThan(0);
    expect(hardenVersionOrNull("2026.105.9")).toBe("2026.0105.0009");
  });

  it("never orders another kind of version", () => {
    expect(compareHardenVersions("0.7.11", "2026.1201.1514")).toBeNull();
    expect(compareHardenVersions("2026.1201.1514", "unknown")).toBeNull();
    expect(hardenVersionOrNull("0.7.11")).toBeNull();
  });
});

describe("release dates and changelog links", () => {
  it("writes a day without a time zone moving it", () => {
    expect(formatHardenReleaseDate("2026-12-01")).toBe("1 Dec 2026");
    expect(formatHardenReleaseDate("2026-01-31")).toBe("31 Jan 2026");
    expect(formatHardenReleaseDate("2026-13-01")).toBeNull();
    expect(formatHardenReleaseDate(null)).toBeNull();
  });

  it("reads the changelog from the fork's repository, at a tag or on the branch", () => {
    expect(hardenChangelogUrl()).toBe(
      "https://raw.githubusercontent.com/harperaa/codeharden/harden/CODEHARDEN-CHANGELOG.md",
    );
    expect(hardenChangelogUrl("v2026.1201.1514")).toBe(
      "https://raw.githubusercontent.com/harperaa/codeharden/v2026.1201.1514/CODEHARDEN-CHANGELOG.md",
    );
    expect(hardenChangelogUrl("a?b#c")).not.toMatch(/[?#]/);
    expect(hardenChangelogPageUrl()).toBe(
      "https://github.com/harperaa/codeharden/blob/harden/CODEHARDEN-CHANGELOG.md",
    );
  });
});
