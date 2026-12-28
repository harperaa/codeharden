import type { HardenReleaseEntry, ReleaseNotes } from "@codeden/contracts";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WhatsNewDialog } from "@/components/harden/whats-new/whats-new-dialog";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

/**
 * "What's new" shows every release since the running one, all open, newest first; the running
 * release and older ones are not listed; a long gap is capped with a link to the full changelog;
 * and without a list it shows the single version's notes as before.
 */
const OFFERED = "2026.1201.1514";
const entry = (version: string, date: string, body: string): HardenReleaseEntry => ({
  version,
  date,
  body,
});
const CHANGELOG_PAGE = "https://github.com/harperaa/codeharden/blob/harden/CODEHARDEN-CHANGELOG.md";

function show(notes: ReleaseNotes) {
  const client = createMockClient();
  vi.spyOn(client.updates, "notes").mockResolvedValue(notes);
  renderWithClient(
    <WhatsNewDialog version={notes.version} open onOpenChange={() => {}} onUpdate={() => {}} />,
    client,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("What's new across skipped releases", () => {
  it("shows every release in between, in order and open; not the running one", async () => {
    show({
      version: OFFERED,
      body: "- newest",
      url: "https://github.com/harperaa/codeharden/releases/tag/v2026.1201.1514",
      releases: {
        entries: [
          entry(OFFERED, "2026-12-01", "- fix: the newest"),
          entry("2026.1201.1417", "2026-12-01", "### codeharden\n- feat: the npm-only one"),
          entry("2026.1124.2300", "2026-11-24", ""),
        ],
        since: "2026.1124.2205",
        more: 0,
        changelogUrl: CHANGELOG_PAGE,
      },
    });
    const releases = await screen.findAllByTestId("whats-new-release");
    expect(releases.map((r) => r.getAttribute("data-version"))).toEqual([
      OFFERED,
      "2026.1201.1417",
      "2026.1124.2300",
    ]);
    expect(within(releases[0] as HTMLElement).getByRole("heading").textContent).toBe(
      `${OFFERED} · 1 Dec 2026`,
    );
    // Every release's notes are on the page at once: nothing to unfold.
    expect(await screen.findByText("fix: the newest")).toBeTruthy();
    expect(await screen.findByText("feat: the npm-only one")).toBeTruthy();
    expect(within(releases[2] as HTMLElement).getByText("No notes for this release.")).toBeTruthy();
    expect(screen.queryByRole("button", { expanded: false })).toBeNull();
    const dialog = screen.getByTestId("whats-new");
    expect(dialog.textContent).not.toContain("2026.1124.2205 ·");
    expect(dialog.textContent).toContain(
      "Every release after 2026.1124.2205, the version you run, newest first.",
    );
    const changelog = screen.getByRole("link", { name: /Full changelog/ });
    expect(changelog.getAttribute("href")).toBe(CHANGELOG_PAGE);
    expect(changelog.getAttribute("rel")).toContain("noopener");
    expect(screen.queryByRole("link", { name: /Release page/ })).toBeNull();
    expect(screen.queryByTestId("whats-new-more")).toBeNull();
  });

  it("caps a long gap and links the rest to the full changelog", async () => {
    show({
      version: OFFERED,
      body: "- newest",
      url: "u",
      releases: {
        entries: [
          entry(OFFERED, "2026-12-01", "- a"),
          entry("2026.1130.1000", "2026-11-30", "- b"),
        ],
        since: "2026.1101.0900",
        more: 7,
        changelogUrl: CHANGELOG_PAGE,
      },
    });
    const more = await screen.findByTestId("whats-new-more");
    expect(more.textContent).toContain(
      "7 earlier releases after 2026.1101.0900 aren't listed here.",
    );
    expect(within(more).getByRole("link").getAttribute("href")).toBe(CHANGELOG_PAGE);
  });

  it("falls back to the offered version's notes when there is no list", async () => {
    show({ version: OFFERED, body: "- the release body", url: "https://example.test/release" });
    expect(await screen.findByText("the release body")).toBeTruthy();
    expect(screen.queryByTestId("whats-new-releases")).toBeNull();
    expect(screen.getByRole("link", { name: /Release page/ }).getAttribute("href")).toBe(
      "https://example.test/release",
    );
    expect(screen.getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  it("says the notes couldn't be loaded when there is neither", async () => {
    show({ version: OFFERED, body: null, url: "https://example.test/release", releases: null });
    expect(await screen.findByText(/The release notes couldn't be loaded/)).toBeTruthy();
  });
});
