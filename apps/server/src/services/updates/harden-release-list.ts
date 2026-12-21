import {
  compareHardenVersions,
  HARDEN_RELEASE_LIST_CAP,
  type HardenReleaseEntry,
  type HardenReleaseList,
  hardenChangelogPageUrl,
  hardenChangelogUrl,
  hardenReleaseTag,
  hardenReleaseUrl,
  hardenVersionOrNull,
  type InstallSource,
  type ReleaseNotes,
} from "@codeden/contracts";
import { hardenUpdateBaseline } from "./harden-baseline";
import { fetchReleaseNotes, type NotesSources } from "./registry";

/**
 * "What's new" for everything a person skipped. The offered version's `CODEHARDEN-CHANGELOG.md`
 * (every build ships it, with one entry per release, so it holds every earlier entry too) is read
 * from raw.githubusercontent.com, the host the notes already fall back to, at the offered
 * version's tag and else on the working branch. Its entries newer than the running version, up to
 * the offered one, become `ReleaseNotes.releases`. When neither copy can be read or holds no
 * entry for the offered version, the notes are fetched exactly as before (`fetchReleaseNotes`).
 */

const TIMEOUT_MS = 5_000;
/** A changelog longer than this many characters is not used (the real one is tens of kilobytes). */
const MAX_CHANGELOG_CHARS = 2_000_000;

/** `## 2026.1201.1514 — 2026-12-01 15:14` (also `## [v2026.1201.1514]`, a dash, or no date). */
const ENTRY_HEADING = /^##\s+\[?v?(\d{4}\.\d{1,4}\.\d{1,4})\]?(?:\s+(.*))?$/;
const DATE = /(\d{4})-(\d{2})-(\d{2})/;

/**
 * The changelog's release entries in file order. An entry runs from its `## <version>` heading to
 * the next `## ` heading; `###` sub-headings (the upstream and fork parts) stay in its body. Text
 * under a `## ` heading that isn't a version belongs to no release and is dropped; a version that
 * appears twice keeps its first entry. Line endings may be CRLF.
 */
export function parseHardenChangelog(markdown: string): HardenReleaseEntry[] {
  const entries: HardenReleaseEntry[] = [];
  const seen = new Set<string>();
  let open: { version: string; date: string | null; lines: string[] } | null = null;
  const close = () => {
    if (open && !seen.has(open.version)) {
      seen.add(open.version);
      entries.push({ version: open.version, date: open.date, body: open.lines.join("\n").trim() });
    }
    open = null;
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (/^##\s/.test(line)) {
      close();
      const match = ENTRY_HEADING.exec(line.trim());
      const version = match?.[1] ? hardenVersionOrNull(match[1]) : null;
      if (version) open = { version, date: entryDate(match?.[2], version), lines: [] };
      continue;
    }
    open?.lines.push(line);
  }
  close();
  return entries;
}

/** The heading's `YYYY-MM-DD`, else the day the version itself names. */
function entryDate(rest: string | undefined, version: string): string | null {
  const match = rest ? DATE.exec(rest) : null;
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const [year, monthDay] = version.split(".");
  if (!year || !monthDay) return null;
  return `${year}-${monthDay.slice(0, 2)}-${monthDay.slice(2, 4)}`;
}

/**
 * The entries newer than `running` (exclusive) up to `offered` (inclusive), newest first, at
 * most `cap` of them. `running` null (not a CodeHarden version) lists everything up to the
 * offered one. Null when the changelog has no entry for the offered version, or the running
 * version is not older than it.
 */
export function releasesBetween(
  entries: HardenReleaseEntry[],
  running: string | null,
  offered: string,
  cap = HARDEN_RELEASE_LIST_CAP,
): HardenReleaseList | null {
  const top = hardenVersionOrNull(offered);
  if (!top || !entries.some((e) => e.version === top)) return null;
  const since = running ? hardenVersionOrNull(running) : null;
  const inRange = entries
    .filter((e) => (compareHardenVersions(e.version, top) ?? 1) <= 0)
    .filter((e) => since === null || (compareHardenVersions(e.version, since) ?? 0) > 0)
    .sort((a, b) => compareHardenVersions(b.version, a.version) ?? 0);
  if (inRange.length === 0) return null;
  return {
    entries: inRange.slice(0, cap),
    since,
    more: Math.max(0, inRange.length - cap),
    changelogUrl: hardenChangelogPageUrl(),
  };
}

/**
 * The CodeHarden version the running copy is, for the start of the list: its own package version
 * (npm installs and the desktop app), or for a source build the version it was made from (the
 * same baseline the update check compares with). Null when it isn't a CodeHarden version.
 */
export function hardenRunningVersion(
  source: InstallSource,
  current: string,
  offered: string,
): string | null {
  return hardenVersionOrNull(hardenUpdateBaseline(source, current, offered));
}

/**
 * The offered version's notes with every release since `running` (see the module comment).
 * `sources.changelog` replaces both changelog URLs, and `""` skips the list (tests).
 */
export async function fetchHardenReleaseNotes(
  version: string,
  running: string | null,
  sources: NotesSources = {},
  doFetch: typeof fetch = fetch,
): Promise<ReleaseNotes> {
  const urls =
    sources.changelog === ""
      ? []
      : sources.changelog
        ? [sources.changelog]
        : [hardenChangelogUrl(hardenReleaseTag(version)), hardenChangelogUrl()];
  const offered = hardenVersionOrNull(version);
  let section: string | null = null;
  for (const url of urls) {
    const text = await readChangelog(url, doFetch);
    if (text === null) continue;
    const entries = parseHardenChangelog(text);
    const releases = releasesBetween(entries, running, version);
    if (releases) {
      const body = releases.entries[0]?.body || null;
      return { version, body, url: hardenReleaseUrl(version), releases };
    }
    // No list (the version asked for is not newer than the running one): its own entry still counts.
    section ??= entries.find((e) => e.version === offered)?.body || null;
  }
  if (section) return { version, body: section, url: hardenReleaseUrl(version) };
  // Today's notes. The changelog was already asked for above, so it isn't asked for again.
  return fetchReleaseNotes(
    version,
    urls.length > 0 ? { ...sources, changelog: "" } : sources,
    doFetch,
  );
}

async function readChangelog(url: string, doFetch: typeof fetch): Promise<string | null> {
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length > MAX_CHANGELOG_CHARS ? null : text;
  } catch {
    return null;
  }
}
