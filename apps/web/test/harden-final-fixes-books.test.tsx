import type { HardenLiveSandboxes } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SandboxLimitsSection } from "@/components/harden/sandboxes/limits-section";
import { LiveSandboxesSection } from "@/components/harden/sandboxes/live-section";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi, mockLiveSandbox } from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * The last fix round's page parts: an unreadable record of sandboxes that must stop is shown
 * with a repair this computer only can make (minor 1); the label-only book says what it does,
 * deletions included (the review's nit); the runner image's limits name what floats.
 */

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

type Api = CodeDenClient["hardenSandboxes"];
const clientWith = (api: Partial<Api>) => {
  const client = createMockClient();
  return { ...client, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } };
};

const since = "2026-11-29T10:00:00.000Z";
const listWith = (extra: Partial<HardenLiveSandboxes>): HardenLiveSandboxes => ({
  remote: false,
  sandboxes: [mockLiveSandbox({ name: "ch-one" })],
  problems: [],
  ...extra,
});

describe("an unreadable must-stop record (minor 1)", () => {
  it("says every sandbox is held, and repairs it on this computer", async () => {
    let state: HardenLiveSandboxes = listWith({
      mustStopBook: { state: "unreadable", since, setAsideAs: null },
    });
    const repairMustStop = vi.fn(async () => {
      const book = {
        state: "repaired" as const,
        since,
        setAsideAs: "must-stop.json.unreadable-1",
      };
      state = { ...state, mustStopBook: book };
      return { book };
    });
    renderWithClient(
      <LiveSandboxesSection />,
      clientWith({ sandboxes: async () => state, repairMustStop }),
      { withRouter: true },
    );
    const notice = await screen.findByTestId("sandbox-live-must-stop-book");
    expect(notice.dataset.state).toBe("unreadable");
    expect(notice.textContent).toMatch(
      /Every sandbox of this install is treated as one that must stop: none is linked, resumed or woken/,
    );
    expect(notice.textContent).toMatch(/Repairing sets the file aside; it isn't deleted/);
    fireEvent.click(screen.getByTestId("sandbox-live-must-stop-book-repair"));
    await waitFor(() => expect(repairMustStop).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("sandbox-live-must-stop-book").dataset.state).toBe("repaired"),
    );
    expect(screen.getByTestId("sandbox-live-must-stop-book").textContent).toMatch(
      /set aside as must-stop\.json\.unreadable-1\. Sandboxes stay held until the minute tick confirms/,
    );
    expect(screen.queryByTestId("sandbox-live-must-stop-book-repair")).toBeNull();
  });

  it("another device sees it but gets no repair button", async () => {
    const sandboxes = async () =>
      listWith({ remote: true, mustStopBook: { state: "unreadable", since, setAsideAs: null } });
    renderWithClient(<LiveSandboxesSection />, clientWith({ sandboxes }), { withRouter: true });
    expect((await screen.findByTestId("sandbox-live-must-stop-book-remote")).textContent).toMatch(
      /Only the computer running the app can repair it/,
    );
    expect(screen.queryByTestId("sandbox-live-must-stop-book-repair")).toBeNull();
  });

  it("nothing is shown while the record reads fine", async () => {
    renderWithClient(
      <LiveSandboxesSection />,
      clientWith({ sandboxes: async () => listWith({}) }),
      { withRouter: true },
    );
    await screen.findAllByTestId("sandbox-row");
    expect(screen.queryByTestId("sandbox-live-must-stop-book")).toBeNull();
  });
});

describe("the label-only book says what it does (the review's nit)", () => {
  it("names the deletion of sign-in test sandboxes, never 'never deleted'", async () => {
    const sandboxes = async () =>
      listWith({ unreadableBooks: [{ backendLabel: "Vercel Sandbox", since }] });
    renderWithClient(<LiveSandboxesSection />, clientWith({ sandboxes }), { withRouter: true });
    const text = (await screen.findByTestId("sandbox-live-unreadable-book")).textContent ?? "";
    expect(text).toMatch(/deleted with its disk if it also carries the sign-in test's label/);
    expect(text).toMatch(/Give this install a project of its own/);
    expect(text).not.toMatch(/never deleted/);
  });
});

describe("the runner image's limits", () => {
  it("say what is locked and what still floats", () => {
    renderWithClient(<SandboxLimitsSection />, createMockClient());
    const text = screen.getByTestId("sandbox-limits").textContent ?? "";
    expect(text).toMatch(/The agent CLIs come from a lockfile .* sha512 .* npm ci/);
    expect(text).toMatch(/vercel\/sandbox\/node:24, by its name/);
    expect(text).toMatch(/Google Chrome stable; the OS packages/);
    expect(text).toMatch(/runner bundle's own dependencies, installed without a lockfile/);
    expect(text).toMatch(/install scripts download, which run as root and aren't checked/);
    expect(text).not.toMatch(/Its own packages are pinned/);
  });
});
