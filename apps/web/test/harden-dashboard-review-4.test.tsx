import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shortenedPath } from "@/components/harden/dashboard/ack-list";
import { useDashboardDemo } from "@/components/harden/dashboard/demo-state";
import { DashboardPage, devBannerText } from "@/components/harden/dashboard/page";
import { realTargetLine, repositoryOf } from "@/components/harden/dashboard/real-target";
import { projectColorSlots, trendProjects } from "@/components/harden/dashboard/trend-strip";
import {
  DASHBOARD_VIEW_STORAGE_KEY,
  useDashboardView,
} from "@/components/harden/dashboard/view-state";
import type { DashboardApi } from "@/lib/api/harden-dashboard-api";
import { createMockClient } from "@/lib/api/mock";
import { mockDashboardApi } from "@/lib/api/mock/harden-dashboard";
import { dashboardScenario } from "@/lib/api/mock/harden-dashboard-scenario";
import { renderWithClient } from "./utils";

/**
 * The fourth independent review's web follow-ups: a development preview with real projects says
 * its buttons are real (M1), project colours never collide (L1), the demo keeps its own view
 * (L2), and the confirm's nits (ticks, long paths).
 */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

const initial = useDashboardView.getState();
beforeEach(() => {
  localStorage.clear();
  useDashboardView.setState(initial, true);
  useDashboardDemo.setState({ on: false });
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

/** The rich scenario as a server answers it: with the Fake provider (a Dev preview) or not. */
function api(devPreview: boolean): DashboardApi {
  const base = mockDashboardApi(dashboardScenario("rich"));
  return {
    ...base,
    rollup: async () => ({
      ...(await base.rollup()),
      ...(devPreview ? { devPreview: true as const } : {}),
    }),
  };
}
const page = (dashboard: DashboardApi) =>
  renderWithClient(<DashboardPage />, { ...createMockClient(), dashboard }, { withRouter: true });
const rowOf = async (title: string) =>
  (await screen.findByText(title)).closest("li") as HTMLElement;

describe("M1: a development preview with real projects says its buttons are real", () => {
  it("the banner's words, with and without projects", async () => {
    expect(devBannerText(true)).toBe("Development preview: no real work here yet.");
    expect(devBannerText(false)).toBe(
      "Development preview: these projects are real; Merge and the other buttons act on them and on GitHub.",
    );
    page(api(true));
    const banner = await screen.findByTestId("dashboard-dev-banner");
    expect(banner.textContent).toContain(devBannerText(false));
  });

  it("a real confirm names the real pull request first", async () => {
    const dashboard = api(true);
    const act = vi.spyOn(dashboard, "act");
    page(dashboard);
    const row = await rowOf("Document the export command");
    fireEvent.click(within(row).getByRole("button", { name: "Merge" }));
    const note = await screen.findByTestId("real-note");
    expect(note.textContent).toBe("Real pull request: this merges example/notes#15 on GitHub.");
    expect(screen.queryByTestId("demo-note")).toBeNull();
    expect(act).not.toHaveBeenCalled();
  });

  it("a one-click action asks first there, naming what it acts on", async () => {
    const dashboard = api(true);
    const act = vi.spyOn(dashboard, "act");
    page(dashboard);
    const row = await rowOf("Search facets: the session stopped with an error");
    fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    const note = await screen.findByTestId("real-note");
    expect(note.textContent).toMatch(
      /^Real work in project Storefront: this runs "Search facets: the session stopped with an error" again/,
    );
    expect(act).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry", hidden: false }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
  });

  it("a normal install keeps one-click actions one click, with no such line", async () => {
    const dashboard = api(false);
    const act = vi.spyOn(dashboard, "act");
    page(dashboard);
    const row = await rowOf("Search facets: the session stopped with an error");
    fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("real-note")).toBeNull();
  });

  it("the demo's confirms say demo data, never real", async () => {
    useDashboardDemo.setState({ on: true });
    page(api(true));
    expect(await screen.findByTestId("dashboard-demo-bar")).toBeTruthy();
    const row = await rowOf("Document the export command");
    fireEvent.click(within(row).getByRole("button", { name: "Merge" }));
    expect((await screen.findByTestId("demo-note")).textContent).toBe(
      "Demo data: nothing real will change.",
    );
    expect(screen.queryByTestId("real-note")).toBeNull();
  });

  it("takes the repository from the item's own address", () => {
    expect(repositoryOf("https://github.com/acme/shop/pull/7")).toBe("acme/shop");
    expect(repositoryOf("https://github.com/acme/shop/issues/7")).toBe("acme/shop");
    expect(repositoryOf("https://example.com/")).toBeNull();
    expect(repositoryOf(undefined)).toBeNull();
    const hold = dashboardScenario("rich").rollup.items.find((i) =>
      i.actions.some((a) => a.kind === "release_hold"),
    );
    if (hold) {
      expect(realTargetLine(hold, "release_hold", "Billing")).toMatch(
        /^Real issue: this takes the hold label off /,
      );
    }
  });
});

describe("L1: project colours never collide among the drawn lines", () => {
  const history = (ids: string[]) => ({
    days: ["2026-11-30"],
    series: ids.map((id) => ({
      projectId: id,
      values: { openPrs: [1], issues: [1], blockers: [0], questions: [0], approvals: [0] },
      sources: ["snapshot" as const],
    })),
    firstSnapshotDay: "2026-11-30",
    generatedAt: "2026-11-30T10:00:00.000Z",
  });

  it("gives every drawn project its own colour, the same for the same set", () => {
    // Many sets of five ids: some share a starting slot, none share a colour.
    for (let n = 0; n < 200; n++) {
      const ids = [0, 1, 2, 3, 4].map((k) => `p-${n}-${k * 7 + n}`);
      const slots = projectColorSlots(ids);
      expect(new Set(slots.values()).size, ids.join()).toBe(5);
      expect(projectColorSlots([...ids].reverse())).toEqual(slots);
    }
  });

  it("draws the seeded scenario's lines in different colours", () => {
    const projects = dashboardScenario("rich").rollup.projects;
    const ids = projects.map((p) => p.projectId);
    const picked = trendProjects(history(ids), projects, null);
    const colours = picked.drawn.map((d) => d.colorClass);
    expect(new Set(colours).size).toBe(colours.length);
  });
});

describe("L2: the demo keeps its own view", () => {
  it("entering or leaving the demo never carries search or filters across", async () => {
    useDashboardView.getState().setSearch("carts");
    useDashboardView.getState().setTrendProject("p-storefront");
    page(api(true));
    fireEvent.click(await screen.findByRole("button", { name: "Show demo data" }));
    expect(await screen.findByTestId("dashboard-demo-bar")).toBeTruthy();
    // The demo starts fresh: every row is there, whatever the real page was filtered to.
    expect(await screen.findByText("Document the export command")).toBeTruthy();
    const search = screen.getByLabelText("Search the dashboard") as HTMLInputElement;
    expect(search.value).toBe("");
    fireEvent.change(search, { target: { value: "invoices" } });
    fireEvent.click(screen.getByRole("button", { name: "Back to real data" }));
    expect(await screen.findByTestId("dashboard-dev-banner")).toBeTruthy();
    // The real page's own choices are as they were, and the demo's weren't kept.
    expect(useDashboardView.getState().search).toBe("carts");
    expect(useDashboardView.getState().trendProject).toBe("p-storefront");
    expect(localStorage.getItem(DASHBOARD_VIEW_STORAGE_KEY) ?? "").not.toContain("invoices");
  });
});

describe("the confirm's nits", () => {
  it("forgets its ticks when it closes", async () => {
    page(api(false));
    const row = await rowOf("Fix token refresh race in checkout");
    const open = () => fireEvent.click(within(row).getByRole("button", { name: /^Merge/ }));
    open();
    const boxes = await screen.findAllByRole("checkbox");
    for (const box of boxes) fireEvent.click(box);
    expect(boxes.every((b) => (b as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("merge-acks")).toBeNull());
    open();
    const again = await screen.findAllByRole("checkbox");
    expect(again.some((b) => (b as HTMLInputElement).checked)).toBe(false);
  });

  it("keeps a long path on one row with its tags: the middle elided, the whole on hover", () => {
    const long = `apps/server/src/${"deeply/nested/".repeat(6)}auth/token-refresh.ts`;
    const short = shortenedPath(long);
    expect([...short].length).toBe(48);
    expect(short.startsWith("apps/server/src/")).toBe(true);
    expect(short.endsWith("auth/token-refresh.ts")).toBe(true);
    expect(short).toContain("…");
    expect(shortenedPath("src/a.ts")).toBe("src/a.ts");
  });

  it("shows a long path's whole name on hover, and its tags beside it", async () => {
    const { Acknowledgements } = await import("@/components/harden/dashboard/ack-list");
    const long = `apps/server/src/${"deeply/nested/".repeat(6)}auth/token-refresh.ts`;
    render(
      <Acknowledgements
        acks={[
          {
            id: "protected_files",
            reason: "It changes 1 protected or sensitive file.",
            confirm: "I've looked at it.",
            files: [{ path: long, why: ["Auth, tokens, secrets"] }],
          },
        ]}
        ticked={new Set()}
        onTick={() => {}}
      />,
    );
    const file = screen.getByTestId("ack-file");
    expect(within(file).getByTestId("ack-file-path").getAttribute("title")).toBe(long);
    expect(file.textContent).toContain("Auth, tokens, secrets");
    expect(file.className).not.toContain("flex-wrap");
  });
});
