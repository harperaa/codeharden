/**
 * "What's new" for every skipped release: the changelog is parsed into one entry per release,
 * the entries between the running version (exclusive) and the offered one (inclusive) are
 * listed newest first, and the notes fall back to today's single-version lookup when the
 * changelog can't be read or has nothing for the offered version. No network: fetch is stubbed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fetchHardenReleaseNotes,
  hardenRunningVersion,
  parseHardenChangelog,
  releasesBetween,
} from "../src/services/updates/harden-release-list";

const CHANGELOG = [
  "# CodeHarden releases",
  "",
  "## 2026.1201.1514 — 2026-12-01 15:14",
  "",
  "### codeharden",
  "- fix(desktop): more time to start",
  "",
  "## 2026.1201.1417 — 2026-12-01 14:17",
  "",
  "### upstream (example/upstream)",
  "- feat(web): a page",
  "",
  "### codeharden",
  "- feat(harden): a dashboard",
  "",
  "## 2026.1124.2205 — 2026-11-24 22:05",
  "",
  "- docs: pictures",
  "",
  "## 2026.1123.1325 — 2026-11-23 13:25",
  "",
  "- fix: an older one",
].join("\n");

const versions = (list: { entries: { version: string }[] } | null) =>
  list?.entries.map((e) => e.version) ?? null;

describe("parsing the changelog", () => {
  it("reads one entry per release with its date, sub-headings kept in the body", () => {
    const entries = parseHardenChangelog(CHANGELOG);
    expect(entries.map((e) => [e.version, e.date])).toEqual([
      ["2026.1201.1514", "2026-12-01"],
      ["2026.1201.1417", "2026-12-01"],
      ["2026.1124.2205", "2026-11-24"],
      ["2026.1123.1325", "2026-11-23"],
    ]);
    expect(entries[1]?.body).toBe(
      "### upstream (example/upstream)\n- feat(web): a page\n\n### codeharden\n- feat(harden): a dashboard",
    );
  });

  it("reads CRLF line endings the same", () => {
    expect(parseHardenChangelog(CHANGELOG.replaceAll("\n", "\r\n"))).toEqual(
      parseHardenChangelog(CHANGELOG),
    );
  });

  it("drops text under a heading that isn't a version and keeps a repeated version's first entry", () => {
    const entries = parseHardenChangelog(
      [
        "## Unreleased",
        "- not a release",
        "## 2026.1201.1514",
        "- first",
        "## 2026.1201.1514extra",
        "- glued to a version",
        "## [v2026.1201.1417] - 2026-12-01",
        "",
        "## 2026.1201.1514 — 2026-12-02 01:00",
        "- duplicate",
      ].join("\n"),
    );
    expect(entries).toEqual([
      // No date on the heading: the version's own day.
      { version: "2026.1201.1514", date: "2026-12-01", body: "- first" },
      { version: "2026.1201.1417", date: "2026-12-01", body: "" },
    ]);
    expect(parseHardenChangelog("no headings at all\n")).toEqual([]);
  });
});

describe("the releases between the running version and the offered one", () => {
  const entries = parseHardenChangelog(CHANGELOG);

  it("lists every release after the running one up to the offered one, newest first", () => {
    const list = releasesBetween(entries, "2026.1123.1325", "2026.1201.1514");
    expect(versions(list)).toEqual(["2026.1201.1514", "2026.1201.1417", "2026.1124.2205"]);
    expect(list).toMatchObject({ since: "2026.1123.1325", more: 0 });
    expect(list?.changelogUrl).toContain("github.com/harperaa/codeharden/");
  });

  it("orders same-day releases by their time and reads npm's form of a version", () => {
    expect(versions(releasesBetween(entries, "2026.1124.2205", "2026.1201.1514"))).toEqual([
      "2026.1201.1514",
      "2026.1201.1417",
    ]);
    expect(
      versions(releasesBetween([...entries].reverse(), "2026.1124.2205", "2026.1201.1514")),
    ).toEqual(["2026.1201.1514", "2026.1201.1417"]);
  });

  it("shows only the offered release when the running one is right below it", () => {
    expect(versions(releasesBetween(entries, "2026.1201.1417", "2026.1201.1514"))).toEqual([
      "2026.1201.1514",
    ]);
  });

  it("leaves out releases newer than the offered one (a branch copy of the changelog)", () => {
    expect(versions(releasesBetween(entries, "2026.1123.1325", "2026.1201.1417"))).toEqual([
      "2026.1201.1417",
      "2026.1124.2205",
    ]);
  });

  it("lists everything up to the offered one when the running version is unknown or missing", () => {
    expect(versions(releasesBetween(entries, null, "2026.1201.1417"))).toEqual([
      "2026.1201.1417",
      "2026.1124.2205",
      "2026.1123.1325",
    ]);
    // A version the changelog never had (a build between releases) bounds the list all the same.
    expect(versions(releasesBetween(entries, "2026.1124.0100", "2026.1201.1417"))).toEqual([
      "2026.1201.1417",
      "2026.1124.2205",
    ]);
  });

  it("caps the list and counts what it left out", () => {
    const list = releasesBetween(entries, null, "2026.1201.1514", 2);
    expect(versions(list)).toEqual(["2026.1201.1514", "2026.1201.1417"]);
    expect(list?.more).toBe(2);
  });

  it("reads the repository's own changelog: from 2026.1124.2205 to 2026.1201.1514 is two releases", () => {
    const real = readFileSync(
      join(import.meta.dirname, "..", "..", "..", "CODEHARDEN-CHANGELOG.md"),
      "utf8",
    );
    const list = releasesBetween(parseHardenChangelog(real), "2026.1124.2205", "2026.1201.1514");
    expect(versions(list)).toEqual(["2026.1201.1514", "2026.1201.1417"]);
    expect(list?.entries[1]?.body).toContain("### codeharden");
  });

  it("has no list when the offered version isn't there or isn't newer", () => {
    expect(releasesBetween(entries, "2026.1123.1325", "2026.1202.0900")).toBeNull();
    expect(releasesBetween(entries, "2026.1201.1514", "2026.1201.1514")).toBeNull();
    expect(releasesBetween(entries, "2026.1123.1325", "0.7.12")).toBeNull();
  });

  it("starts a source build at the version it was made from, an install at its own", () => {
    expect(hardenRunningVersion("packaged", "2026.1124.2205", "2026.1201.1514")).toBe(
      "2026.1124.2205",
    );
    expect(hardenRunningVersion("desktop", "2026.105.518", "2026.1201.1514")).toBe(
      "2026.0105.0518",
    );
    expect(hardenRunningVersion("packaged", "0.7.11", "0.7.12")).toBeNull();
  });
});

type Route = { status: number; body: string } | "offline";

function stubFetch(routes: Record<string, Route>) {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(String(url));
    const route = routes[String(url)];
    if (route === "offline") throw new TypeError("fetch failed");
    if (!route) return new Response("not found", { status: 404 });
    return new Response(route.body, { status: route.status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const RAW = "https://raw.githubusercontent.com/harperaa/codeharden";
const AT_TAG = `${RAW}/v2026.1201.1514/CODEHARDEN-CHANGELOG.md`;
const ON_BRANCH = `${RAW}/harden/CODEHARDEN-CHANGELOG.md`;
const API = "https://api.github.com/repos/harperaa/codeharden/releases/tags/v2026.1201.1514";

describe("fetching the notes", () => {
  it("reads the offered version's changelog at its tag, on the hosts the notes already use", async () => {
    const { fetch, calls } = stubFetch({ [AT_TAG]: { status: 200, body: CHANGELOG } });
    const notes = await fetchHardenReleaseNotes("2026.1201.1514", "2026.1124.2205", {}, fetch);
    expect(versions(notes.releases ?? null)).toEqual(["2026.1201.1514", "2026.1201.1417"]);
    expect(notes.body).toBe("### codeharden\n- fix(desktop): more time to start");
    expect(notes.url).toBe("https://github.com/harperaa/codeharden/releases/tag/v2026.1201.1514");
    expect(calls).toEqual([AT_TAG]);
  });

  it("falls back to the branch's changelog when the tag's can't be read", async () => {
    const { fetch, calls } = stubFetch({
      [AT_TAG]: "offline",
      [ON_BRANCH]: { status: 200, body: CHANGELOG },
    });
    const notes = await fetchHardenReleaseNotes("2026.1201.1514", "2026.1123.1325", {}, fetch);
    expect(notes.releases?.entries).toHaveLength(3);
    expect(calls).toEqual([AT_TAG, ON_BRANCH]);
  });

  it("falls back to today's single-version notes when no changelog has the version", async () => {
    const { fetch, calls } = stubFetch({
      [ON_BRANCH]: { status: 200, body: "# CodeHarden releases\n\nnothing parsable\n" },
      [API]: { status: 200, body: JSON.stringify({ body: "Release body", html_url: "http://r" }) },
    });
    const notes = await fetchHardenReleaseNotes("2026.1201.1514", "2026.1124.2205", {}, fetch);
    expect(notes).toEqual({ version: "2026.1201.1514", body: "Release body", url: "http://r" });
    // The branch's changelog was read once; today's lookup doesn't ask for it again.
    expect(calls).toEqual([AT_TAG, ON_BRANCH, API]);
  });

  it("never turns an unreachable changelog into an error", async () => {
    const { fetch, calls } = stubFetch({
      [AT_TAG]: "offline",
      [ON_BRANCH]: "offline",
      [API]: "offline",
    });
    const notes = await fetchHardenReleaseNotes("2026.1201.1514", "2026.1124.2205", {}, fetch);
    expect(notes.body).toBeNull();
    expect(notes.releases).toBeUndefined();
    expect(notes.url).toBe("https://github.com/harperaa/codeharden/releases/tag/v2026.1201.1514");
    // Each host is asked once: the branch's changelog isn't asked for a second time.
    expect(calls).toEqual([AT_TAG, ON_BRANCH, API]);
  });

  it("keeps a version's own notes when there is no list (the running version asked for)", async () => {
    const { fetch, calls } = stubFetch({ [AT_TAG]: { status: 200, body: CHANGELOG } });
    const notes = await fetchHardenReleaseNotes("2026.1201.1514", "2026.1201.1514", {}, fetch);
    expect(notes).toEqual({
      version: "2026.1201.1514",
      body: "### codeharden\n- fix(desktop): more time to start",
      url: "https://github.com/harperaa/codeharden/releases/tag/v2026.1201.1514",
    });
    expect(calls).toEqual([AT_TAG, ON_BRANCH]);
  });

  it("skips the list when the test override turns the changelog off", async () => {
    const { fetch, calls } = stubFetch({
      "http://notes.test/2026.1201.1514": { status: 200, body: JSON.stringify({ body: "B" }) },
    });
    const notes = await fetchHardenReleaseNotes(
      "2026.1201.1514",
      null,
      { releaseApi: "http://notes.test/{version}", changelog: "" },
      fetch,
    );
    expect(notes.body).toBe("B");
    expect(calls).toEqual(["http://notes.test/2026.1201.1514"]);
  });
});
