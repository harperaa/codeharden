import { z } from "zod";
import { hardenVersionOf } from "./harden-channel";
import { HARDEN_VERSION_PATTERN } from "./harden-version";

/**
 * "What's new" across every release a person skipped: the notes of each CodeHarden release newer
 * than the running one, up to the offered one, read from `CODEHARDEN-CHANGELOG.md` (one entry per
 * release, every build ships with it). The server builds the list
 * (`apps/server/src/services/updates/harden-release-list.ts`) and sends it with the offered
 * version's notes as `ReleaseNotes.releases`; the web panel shows every entry, newest first.
 */

/** At most this many releases are listed; the rest are left to the full changelog. */
export const HARDEN_RELEASE_LIST_CAP = 20;

/** One release's entry of the changelog. */
export const HardenReleaseEntry = z.object({
  /** The CodeHarden version, `YYYY.MMDD.HHMM` with its zeros. */
  version: z.string().regex(HARDEN_VERSION_PATTERN),
  /** The release day as the entry's heading gives it (`YYYY-MM-DD`), else the version's own. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  /** The entry's Markdown, untrusted: render it with the sanitising renderer. Empty when bare. */
  body: z.string(),
});
export type HardenReleaseEntry = z.infer<typeof HardenReleaseEntry>;

/** The releases between the running version (exclusive) and the offered one (inclusive). */
export const HardenReleaseList = z.object({
  /** Newest first; the offered version is the first entry. */
  entries: z.array(HardenReleaseEntry).min(1),
  /** The version the list starts after (the running one), null when it isn't a CodeHarden version. */
  since: z.string().nullable(),
  /** Older releases in the gap that the cap left out (read them in the full changelog). */
  more: z.number().int().min(0),
  /** The full changelog on GitHub. */
  changelogUrl: z.string(),
});
export type HardenReleaseList = z.infer<typeof HardenReleaseList>;

/**
 * Compare two CodeHarden versions in either form (`2026.0105.0518` or npm's `2026.105.518`) by
 * their numbers: negative when `a` is older, 0 when equal, positive when newer. Null when either
 * is not a CodeHarden version, so another kind of number is never ordered by accident.
 */
export function compareHardenVersions(a: string, b: string): number | null {
  const x = hardenFields(a);
  const y = hardenFields(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The padded CodeHarden form of a version, or null when it isn't one. */
export function hardenVersionOrNull(version: string): string | null {
  const padded = hardenVersionOf(version.trim().replace(/^v/, ""));
  return HARDEN_VERSION_PATTERN.test(padded) ? padded : null;
}

function hardenFields(version: string): number[] | null {
  const padded = hardenVersionOrNull(version);
  return padded ? padded.split(".").map(Number) : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-01` as `1 Dec 2026`, without a time zone shifting the day; null when malformed. */
export function formatHardenReleaseDate(date: string | null): string | null {
  const match = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!match) return null;
  const month = MONTHS[Number(match[2]) - 1];
  const day = Number(match[3]);
  if (!month || day < 1 || day > 31) return null;
  return `${day} ${month} ${match[1]}`;
}
