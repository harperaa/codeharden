import type { DashboardHistory, DashboardItem } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visiblePath } from "@/components/harden/dashboard/ack-list";
import { ActionDialog } from "@/components/harden/dashboard/action-dialog";
import { BAND_HEX, hueOf } from "@/components/harden/dashboard/colors";
import { readingLabel } from "@/components/harden/dashboard/logic";
import { DashboardPage } from "@/components/harden/dashboard/page";
import { chartMax } from "@/components/harden/dashboard/trend-chart";
import { PROJECT_HEX, trendProjects, trendSeries } from "@/components/harden/dashboard/trend-strip";
import { useDashboardView } from "@/components/harden/dashboard/view-state";
import { createMockClient } from "@/lib/api/mock";
import { mockDashboardApi } from "@/lib/api/mock/harden-dashboard";
import { dashboardScenario } from "@/lib/api/mock/harden-dashboard-scenario";
import { renderWithClient } from "./utils";

/**
 * The second independent review: the confirm shows everything it asks the person to vouch for
 * and follows the item as it is now (N2, N3, N8), the mock counts Held like the server (N7), and
 * the usability points (reading files, the trend's words, Others, the legends, the colours).
 */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

const initial = useDashboardView.getState();
beforeEach(() => {
  localStorage.clear();
  useDashboardView.setState(initial, true);
  vi.clearAllMocks();
});
afterEach(() => localStorage.clear());

const rich = () => dashboardScenario("rich").rollup.items;
const itemNo = (n: number) => rich().find((i) => i.pr?.number === n) as DashboardItem;

/** The dialog over one item, with a button that swaps it for another (the item as it is now). */
function Swap({ first, then }: { first: DashboardItem; then: DashboardItem }) {
  const [item, setItem] = useState(first);
  return (
    <>
      <button type="button" onClick={() => setItem(then)}>
        swap
      </button>
      <ActionDialog item={item} action="merge" onClose={() => {}} />
    </>
  );
}

const mergeButton = () => screen.getByRole("button", { name: "Merge" }) as HTMLButtonElement;
/** The swap button sits outside the modal dialog, which hides the rest of the page from roles. */
const swap = () => fireEvent.click(screen.getByRole("button", { name: "swap", hidden: true }));

describe("the merge confirm (N2, N3, N8)", () => {
  it("N2: lists every file the one tick vouches for, once each with why, and the count", () => {
    const paths = Array.from({ length: 13 }, (_, i) => `.github/workflows/w${i}.yml`);
    const item: DashboardItem = {
      ...itemNo(142),
      pr: { ...(itemNo(142).pr as NonNullable<DashboardItem["pr"]>), mergeMethod: "merge" },
      mergeAcknowledgements: [
        {
          id: "protected_files",
          reason: "Changes 13 protected or sensitive files.",
          confirm: "I reviewed the changes to these 13 files",
          files: paths.map((path) => ({ path, why: ["protected", "CI and release"] })),
        },
      ],
    };
    renderWithClient(<Swap first={item} then={item} />, createMockClient());
    const list = screen.getByRole("list", { name: "Protected and sensitive files: 13" });
    const rows = within(list).getAllByTestId("ack-file");
    expect(rows.map((li) => li.textContent)).toEqual(
      paths.map((p) => `${p}protected · CI and release`),
    );
    expect(screen.getByText("Protected and sensitive files (13)")).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    // D1: the confirm says how it lands.
    expect(screen.getByTestId("merge-method").textContent).toBe("a merge commit");
  });

  it("L4: shows hidden characters, marks hidden names, and keeps look-alike rows apart", () => {
    const item: DashboardItem = {
      ...itemNo(142),
      mergeAcknowledgements: [
        {
          id: "protected_files",
          reason: "Changes 3 protected or sensitive files.",
          confirm: "I reviewed the changes to these 3 files",
          files: [
            { path: ".github/workflows/***.yml", why: ["protected"], hidden: true },
            { path: ".github/workflows/***.yml", why: ["protected"], hidden: true },
            { path: "src/c​i.ts", why: ["unusual characters"] },
          ],
        },
      ],
    };
    renderWithClient(<Swap first={item} then={item} />, createMockClient());
    const rows = screen.getAllByTestId("ack-file");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain("(name hidden: looks like a secret)");
    expect(rows[2]?.textContent).toContain("src/c⟨U+200B⟩i.ts");
    expect(visiblePath("a\nb‮.yml")).toBe("a⟨U+000A⟩b⟨U+202E⟩.yml");
  });

  it("N3: clears the ticks when a reason's words change, even with the same ids", () => {
    const one = itemNo(142);
    const ack = one.mergeAcknowledgements?.[0];
    if (!ack) throw new Error("no ack");
    const grown: DashboardItem = {
      ...one,
      mergeAcknowledgements: [
        { ...ack, reason: "Changes 3 protected or sensitive files.", files: [] },
      ],
    };
    renderWithClient(<Swap first={one} then={grown} />, createMockClient());
    fireEvent.click(screen.getByRole("checkbox"));
    expect(mergeButton().disabled).toBe(false);
    swap();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect(mergeButton().disabled).toBe(true);
  });

  it("N8: disables Merge once the item no longer offers it, and says why", () => {
    const offered = itemNo(15);
    const gone: DashboardItem = {
      ...offered,
      actions: offered.actions.filter((a) => a.kind !== "merge"),
      note: "Merge isn't offered here: a check failed.",
    };
    renderWithClient(<Swap first={offered} then={gone} />, createMockClient());
    expect(mergeButton().disabled).toBe(false);
    swap();
    expect(mergeButton().disabled).toBe(true);
    expect(screen.getByTestId("not-offered").textContent).toContain("a check failed");
  });
});

async function page() {
  const client = { ...createMockClient(), dashboard: mockDashboardApi(dashboardScenario("rich")) };
  return renderWithClient(<DashboardPage />, client, { withRouter: true });
}

describe("the page (usability)", () => {
  it("says a pull request's files are being read, with when the last read was, and no Merge yet", async () => {
    await page();
    const row = (await screen.findByText("Add tags to notes")).closest("li") as HTMLElement;
    expect(within(row).getByTestId("reading-files").textContent).toContain("Reading files…");
    expect(within(row).getByTestId("row-reading").textContent).toMatch(/last read \d+s ago/);
    expect(within(row).queryByText(/brief on its way/)).toBeNull();
    expect(within(row).queryByRole("button", { name: "Open pull request" })).toBeNull();
    expect(readingLabel(null, Date.now())).toMatch(/first read since the app started/);
  });

  it("counts the issues a figure lists, not the items", async () => {
    await page();
    const line = (await screen.findAllByTestId("project-line")).find(
      (l) => l.getAttribute("data-project") === "p-storefront",
    ) as HTMLElement;
    fireEvent.click(within(line).getByRole("button", { name: /Open issues/ }));
    await waitFor(() =>
      expect(within(line).getByTestId("line-count").textContent).toBe("3 open issues"),
    );
  });

  it("names the trend's blockers apart from the line's, and says what each counts", async () => {
    await page();
    const charts = await screen.findAllByTestId("trend-chart");
    const label = within(charts[2] as HTMLElement).getByText("Inbox blockers");
    expect(label.getAttribute("title")).toMatch(/Not the project line's Blockers/);
    const line = (await screen.findAllByTestId("project-line"))[0] as HTMLElement;
    expect(
      within(line)
        .getByRole("button", { name: /Blocker/ })
        .getAttribute("title"),
    ).toMatch(/The trend's Inbox blockers counts only the inbox's blocking notices/);
  });

  it("picks out a project's line in every chart from the legend, by hover, focus or tap", async () => {
    await page();
    const [first] = await screen.findAllByTestId("trend-legend-item");
    if (!first) throw new Error("no legend");
    const id = () =>
      document.querySelectorAll("[data-highlighted]").length /
      screen.getAllByTestId("trend-chart").length;
    fireEvent.mouseEnter(first);
    expect(id()).toBe(1);
    fireEvent.mouseLeave(first);
    expect(document.querySelectorAll("[data-highlighted]")).toHaveLength(0);
    // A tap keeps it (a phone has no hover); a second tap lets it go.
    fireEvent.click(first);
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(id()).toBe(1);
    fireEvent.click(first);
    expect(document.querySelectorAll("[data-highlighted]")).toHaveLength(0);
  });

  it("shows the gauges' ranges as text on a tap or focus, not only on hover", async () => {
    await page();
    const legend = within(await screen.findByTestId("scale-legend")).getByRole("button");
    expect(screen.queryByTestId("scale-ranges")).toBeNull();
    fireEvent.click(legend);
    expect(screen.getByTestId("scale-ranges").textContent).toContain("80–100");
    fireEvent.blur(legend);
    expect(screen.queryByTestId("scale-ranges")).toBeNull();
    fireEvent.focus(legend);
    expect(screen.getByTestId("scale-ranges")).toBeTruthy();
  });
});

describe("the trend's lines", () => {
  const history = (n: number): DashboardHistory => ({
    days: ["2026-11-29", "2026-11-30"],
    series: Array.from({ length: n }, (_, i) => ({
      projectId: `p${i}`,
      values: {
        openPrs: [i + 1, i + 2],
        issues: [1, 1],
        blockers: [0, 0],
        questions: [0, 0],
        approvals: [0, 0],
      },
      sources: ["derived", "snapshot"],
    })),
    firstSnapshotDay: "2026-11-30",
    generatedAt: "2026-11-30T10:00:00.000Z",
  });
  const projects = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ projectId: `p${i}`, name: `project ${i}` }));

  it("draws Others as its own, and scales by the named projects", () => {
    const h = history(12);
    const s = trendSeries(h, "openPrs", trendProjects(h, projects(12), null));
    const others = s.lines.find((l) => l.id === "others");
    expect(others?.others).toBe(true);
    expect(others?.name).toBe("Others (7)");
    // The named five (the busiest) reach 13 at most; Others adds up seven and goes far above:
    // it is drawn at the top, and the named lines keep the whole height.
    expect(chartMax(s.lines)).toBe(13);
    expect(Math.max(...((others?.values ?? []) as number[]))).toBe(35);
  });

  it("keeps every project colour well apart from the gauges' five bands", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const p of PROJECT_HEX) {
        for (const band of Object.values(BAND_HEX)) {
          const d = Math.abs(hueOf(p[theme]) - hueOf(band[theme]));
          expect(Math.min(d, 360 - d), `${p[theme]} vs ${band[theme]}`).toBeGreaterThanOrEqual(15);
        }
      }
    }
  });
});

describe("the mock (N7)", () => {
  it("keeps Held as it was after an action, as the server counts it", async () => {
    const api = mockDashboardApi(dashboardScenario("rich"));
    const held = async () =>
      (await api.rollup()).projects.map((p) => [p.projectId, p.stats.held] as const);
    const before = await held();
    const item = (await api.rollup()).items.find((i) => i.kind === "question");
    if (!item) throw new Error("no question");
    await api.act({ itemId: item.id, action: "dismiss" });
    expect(await held()).toEqual(before);
  });

  it("gives every pull request row that isn't offered Merge the server's note", () => {
    for (const item of rich()) {
      if (item.kind !== "pull_request") continue;
      if (item.actions.some((a) => a.kind === "merge")) continue;
      expect(item.note, item.title).toMatch(/^Merge isn't offered here: /);
    }
  });
});
