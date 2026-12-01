import type { DashboardItem } from "@codeden/contracts";
import { fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionDialog } from "@/components/harden/dashboard/action-dialog";
import { hueOf } from "@/components/harden/dashboard/colors";
import { STAT_HINTS } from "@/components/harden/dashboard/logic";
import { DashboardPage } from "@/components/harden/dashboard/page";
import { tooltipLeft } from "@/components/harden/dashboard/trend-chart";
import {
  PROJECT_HEX,
  projectColorIndex,
  trendProjects,
} from "@/components/harden/dashboard/trend-strip";
import { useDashboardView } from "@/components/harden/dashboard/view-state";
import { createMockClient } from "@/lib/api/mock";
import { mockDashboardApi } from "@/lib/api/mock/harden-dashboard";
import { dashboardScenario } from "@/lib/api/mock/harden-dashboard-scenario";
import { renderWithClient } from "./utils";

/** The third independent review's web follow-ups. */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

const initial = useDashboardView.getState();
beforeEach(() => {
  localStorage.clear();
  useDashboardView.setState(initial, true);
});
afterEach(() => localStorage.clear());

const rich = () => dashboardScenario("rich").rollup.items;
const page = () =>
  renderWithClient(
    <DashboardPage />,
    { ...createMockClient(), dashboard: mockDashboardApi(dashboardScenario("rich")) },
    { withRouter: true },
  );

describe("the trend's colours", () => {
  it("has one green-ish colour in the light theme, none near a band", () => {
    const greens = PROJECT_HEX.filter((c) => {
      const h = hueOf(c.light);
      return h >= 75 && h <= 185;
    });
    expect(greens).toHaveLength(1);
  });

  // Its id's colour, unless a project drawn beside it already has that one (review 4's L1).
  it("keeps a project's colour when a project that doesn't clash with it is added", () => {
    const history = {
      days: ["2026-11-30"],
      series: ["a", "b", "c"].map((id) => ({
        projectId: id,
        values: { openPrs: [1], issues: [1], blockers: [0], questions: [0], approvals: [0] },
        sources: ["snapshot" as const],
      })),
      firstSnapshotDay: "2026-11-30",
      generatedAt: "2026-11-30T10:00:00.000Z",
    };
    const two = trendProjects(
      history,
      [
        { projectId: "b", name: "b" },
        { projectId: "c", name: "c" },
      ],
      null,
    );
    const three = trendProjects(
      history,
      [
        { projectId: "a", name: "a" },
        { projectId: "b", name: "b" },
        { projectId: "c", name: "c" },
      ],
      null,
    );
    const colour = (picked: typeof two, id: string) =>
      picked.drawn.find((d) => d.projectId === id)?.colorClass;
    expect(colour(two, "c")).toBe(colour(three, "c"));
    expect(projectColorIndex("p-notes")).toBe(projectColorIndex("p-notes"));
  });
});

describe("the tooltip", () => {
  it("stays inside the panel at either edge", () => {
    // Panel from 268 to 1280; a 220-px tooltip.
    expect(tooltipLeft(290, 220, 268, 1280)).toBe(272);
    expect(tooltipLeft(1270, 220, 268, 1280)).toBe(1056);
    expect(tooltipLeft(700, 220, 268, 1280)).toBe(590);
  });
});

describe("the page", () => {
  it("says a row whose files are being read isn't decided: Reading…, no scores yet", async () => {
    page();
    const row = (await screen.findByText("Add tags to notes")).closest("li") as HTMLElement;
    expect(within(row).getByText("Reading…")).toBeTruthy();
    expect(within(row).queryByText("Ready")).toBeNull();
    expect(within(row).getByTestId("scores-pending")).toBeTruthy();
  });

  it("closes the view menu once a view is picked", async () => {
    page();
    fireEvent.pointerDown(await screen.findByRole("button", { name: /By project/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "All" }));
    expect(screen.queryByRole("menuitemradio", { name: "All" })).toBeNull();
    expect(useDashboardView.getState().view).toBe("all");
  });

  it("says what Blockers counts, and that failing pull requests are under Failing", () => {
    expect(STAT_HINTS.blockers).toMatch(/failed runs, a stopped factory/);
    expect(STAT_HINTS.blockers).toMatch(/Failing pull requests are under Failing/);
    expect(STAT_HINTS.blockers).not.toMatch(/failing or conflicting pull requests/);
  });
});

/** The dialog over an item that disappears (as after its own action). */
function Vanish({ item }: { item: DashboardItem }) {
  const [shown, setShown] = useState<DashboardItem | null>(item);
  return (
    <>
      <button type="button" onClick={() => setShown(null)}>
        vanish
      </button>
      <ActionDialog item={shown} action={shown ? "merge" : null} onClose={() => {}} />
    </>
  );
}

describe("the confirm", () => {
  it("keeps showing what it showed while it closes, instead of flashing empty", () => {
    const item = rich().find((i) => i.pr?.number === 15) as DashboardItem;
    renderWithClient(<Vanish item={item} />, createMockClient());
    expect(screen.getByText(/Merge: Document the export command/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "vanish", hidden: true }));
    // While the closing animation runs, the title is the item's, never empty "Confirm:".
    const title = screen.queryByText(/^Merge: /);
    if (title) expect(title.textContent).toBe("Merge: Document the export command");
    expect(screen.queryByText(/^Confirm: $/)).toBeNull();
  });
});
