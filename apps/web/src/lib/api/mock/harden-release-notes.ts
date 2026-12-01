import {
  HARDEN_RELEASE_LIST_CAP,
  type HardenReleaseEntry,
  hardenChangelogPageUrl,
  hardenReleaseUrl,
  type ReleaseNotes,
} from "@codeden/contracts";

/**
 * The mock UI's update (`?mock-update`): a copy on 2026.1123.1325 offered 2026.1201.1514, with
 * three releases in between, so "What's new" shows every release a person skipped.
 */
export const HARDEN_MOCK_UPDATE = { current: "2026.1123.1325", latest: "2026.1201.1514" };

const MOCK_RELEASES: HardenReleaseEntry[] = [
  {
    version: "2026.1201.1514",
    date: "2026-12-01",
    body: "### codeharden\n- fix(desktop): give the server more time to start on a busy machine",
  },
  {
    version: "2026.1201.1417",
    date: "2026-12-01",
    body: [
      "### upstream",
      "- feat(web): give each project a Memory page",
      "- fix(providers): wait for provider and model lists to settle",
      "",
      "### codeharden",
      "- feat(harden): Dashboard page, gauges, trend strip and sidebar entry",
      "- fix(deps): patch updates",
    ].join("\n"),
  },
  {
    version: "2026.1124.2205",
    date: "2026-11-24",
    body: [
      "### codeharden",
      "- feat(harden): cloud sandboxes for sessions, switched off until you turn them on",
      "- docs: refresh the README's pictures",
    ].join("\n"),
  },
];

/** The mock's notes for `version`: the demo releases up to it, or a single note otherwise. */
export function hardenMockReleaseNotes(version: string): ReleaseNotes {
  const top = MOCK_RELEASES.findIndex((r) => r.version === version);
  if (top === -1) {
    return {
      version,
      body: `### What's new in ${version}\n\n- Mock release notes.`,
      url: hardenReleaseUrl(version),
    };
  }
  const entries = MOCK_RELEASES.slice(top, top + HARDEN_RELEASE_LIST_CAP);
  return {
    version,
    body: entries[0]?.body ?? null,
    url: hardenReleaseUrl(version),
    releases: {
      entries,
      since: HARDEN_MOCK_UPDATE.current,
      more: 0,
      changelogUrl: hardenChangelogPageUrl(),
    },
  };
}
