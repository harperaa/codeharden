import {
  type DashboardHistory,
  type DashboardItem,
  dashboardBand,
  type VerificationActiveCount,
} from "@codeden/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BAND_HEX, CARD_HEX, contrastRatio, hueOf } from "@/components/harden/dashboard/colors";
import { ScoreGauge } from "@/components/harden/dashboard/gauge";
import {
  ageLabel,
  filterItems,
  groupItems,
  projectItems,
} from "@/components/harden/dashboard/logic";
import { DashboardNavRow } from "@/components/harden/dashboard/nav-row";
import { DashboardPage } from "@/components/harden/dashboard/page";
import { segments } from "@/components/harden/dashboard/trend-chart";
import { knownDays, trendProjects, trendSeries } from "@/components/harden/dashboard/trend-strip";
import {
  DASHBOARD_VIEW_STORAGE_KEY,
  useDashboardView,
} from "@/components/harden/dashboard/view-state";
import type { CodeDenClient } from "@/lib/api";
import { ApiRequestError } from "@/lib/api/http";
import { createMockClient } from "@/lib/api/mock";
import { mockDashboardApi } from "@/lib/api/mock/harden-dashboard";
import { type DashboardVariant, dashboardScenario } from "@/lib/api/mock/harden-dashboard-scenario";
import { renderWithClient } from "./utils";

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

function clientWith(variant: DashboardVariant | CodeDenClient["dashboard"]): CodeDenClient {
  const dashboard =
    typeof variant === "string" ? mockDashboardApi(dashboardScenario(variant)) : variant;
  return { ...createMockClient(), dashboard };
}

const rich = () => dashboardScenario("rich").rollup.items;
const rows = () => screen.queryAllByTestId("dashboard-row");
async function page(variant: DashboardVariant | CodeDenClient["dashboard"] = "rich") {
  const client = clientWith(variant);
  const view = renderWithClient(<DashboardPage />, client, { withRouter: true });
  return { ...view, client };
}

describe("the gauge", () => {
  it("always shows the number and a word, and says both to a screen reader", () => {
    renderWithClient(<ScoreGauge kind="risk" value={83} />);
    const img = screen.getByRole("img", { name: "Risk 83 of 100, very high risk" });
    expect(within(img).getByText("83")).toBeTruthy();
    expect(screen.getByText("Very high risk")).toBeTruthy();
  });

  it("shows a dash and says why for an item that isn't a merge", () => {
    renderWithClient(<ScoreGauge kind="confidence" value={null} />);
    expect(
      screen.getByRole("img", { name: "Merge confidence: not scored, not a merge" }),
    ).toBeTruthy();
    expect(screen.getByText("Not a merge")).toBeTruthy();
  });

  it("colours by how safe, at the band edges", () => {
    const band = (kind: "risk" | "confidence", value: number) => {
      const { container, unmount } = renderWithClient(<ScoreGauge kind={kind} value={value} />);
      const b = container.querySelector("[data-band]")?.getAttribute("data-band");
      unmount();
      return b;
    };
    expect([19, 20, 39, 40, 59, 60, 79, 80].map((v) => band("risk", v))).toEqual([
      "blue",
      "green",
      "green",
      "yellow",
      "yellow",
      "orange",
      "orange",
      "red",
    ]);
    expect([80, 79, 60, 59, 40, 39, 20, 19].map((v) => band("confidence", v))).toEqual([
      "blue",
      "green",
      "green",
      "yellow",
      "yellow",
      "orange",
      "orange",
      "red",
    ]);
    expect(dashboardBand("risk", 0)).toBe("blue");
  });

  it("reaches 3:1 against the card in both themes", () => {
    for (const [band, hex] of Object.entries(BAND_HEX)) {
      expect([band, contrastRatio(hex.light, CARD_HEX.light) >= 3]).toEqual([band, true]);
      expect([band, contrastRatio(hex.dark, CARD_HEX.dark) >= 3]).toEqual([band, true]);
    }
  });

  it("keeps the light theme's yellow a yellow, well apart from orange", () => {
    const yellow = hueOf(BAND_HEX.yellow.light);
    const orange = hueOf(BAND_HEX.orange.light);
    expect(yellow).toBeGreaterThanOrEqual(40);
    expect(yellow).toBeLessThanOrEqual(60);
    expect(yellow - orange).toBeGreaterThanOrEqual(15);
  });
});

describe("filtering and grouping", () => {
  it("filters by search, type, state and needs-you", () => {
    const items = rich();
    expect(
      filterItems(items, { search: "#142", types: [], states: [], needsYouOnly: false }).map(
        (i) => i.id,
      ),
    ).toEqual(["pr:p-storefront:142"]);
    const questions = filterItems(items, {
      search: "",
      types: ["question"],
      states: [],
      needsYouOnly: false,
    });
    expect(questions.every((i) => i.kind === "question")).toBe(true);
    const mine = filterItems(items, { search: "", types: [], states: [], needsYouOnly: true });
    expect(mine.some((i) => i.kind === "held_issue")).toBe(false);
    const named = filterItems(
      items,
      { search: "billing", types: [], states: ["held"], needsYouOnly: false },
      (id) => (id === "p-billing" ? "Billing API" : ""),
    );
    // A held issue and a session on a security hold, both in Billing API.
    expect(named.map((i) => i.id)).toEqual(["held:p-billing:64", "sandbox-hold:s-hold"]);
  });

  it("narrows a project to the figure clicked on its line", () => {
    const items = rich();
    expect(projectItems(items, "p-storefront", "failing").map((i) => i.id)).toEqual([
      "pr:p-storefront:138",
    ]);
    expect(projectItems(items, "p-storefront", "questions").map((i) => i.kind)).toEqual([
      "question",
    ]);
    // Four from its work, plus a sandbox that must stop and an open public link.
    expect(projectItems(items, "p-storefront", null)).toHaveLength(6);
    expect(projectItems(items, "p-storefront", "blockers").map((i) => i.kind)).toContain(
      "sandbox_must_stop",
    );
  });

  it("groups by priority, type and age", () => {
    const items = rich();
    expect(groupItems(items, "priority", Date.now()).map((g) => g.key)).toEqual([
      "high",
      "normal",
      "low",
    ]);
    expect(groupItems(items, "type", Date.now())[0]?.key).toBe("pull_request");
    const ages = groupItems(items, "age", Date.now());
    expect(ages.map((g) => g.key)).toEqual(["today", "week", "month"]);
    expect(ages.flatMap((g) => g.items)).toHaveLength(items.length);
  });

  it("writes ages short", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(ageLabel("2026-11-30T11:55:00Z", now)).toBe("5m");
    expect(ageLabel("2026-11-29T12:00:00Z", now)).toBe("24h");
    expect(ageLabel("2026-11-20T12:00:00Z", now)).toBe("10d");
  });
});

describe("the trend", () => {
  const values = (openPrs: Array<number | null>, issues: Array<number | null>) => ({
    openPrs,
    issues,
    blockers: [null, 0, 0, 0],
    questions: [null, null, null, null],
    approvals: [null, 0, 0, 1],
  });
  const history = (n = 2): DashboardHistory => ({
    days: ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"],
    series: Array.from({ length: n }, (_, i) => ({
      projectId: `p${i}`,
      values: values([null, i + 1, null, i + 2], [null, 1, 1, i]),
      sources: ["none", "derived", "none", "snapshot"],
    })),
    firstSnapshotDay: "2026-11-30",
    generatedAt: "2026-11-30T12:00:00.000Z",
  });
  const projects = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ projectId: `p${i}`, name: `Project ${i}` }));

  it("draws a line per project, with the total, and keeps unknown days as gaps", () => {
    const h = history(2);
    const s = trendSeries(h, "openPrs", trendProjects(h, projects(2), null));
    expect(s.lines.map((l) => [l.name, l.values])).toEqual([
      ["Project 0", [null, 1, null, 2]],
      ["Project 1", [null, 2, null, 3]],
    ]);
    expect(s.total).toEqual([null, 3, null, 5]);
    expect(trendSeries(h, "issues", trendProjects(h, projects(2), null)).total).toEqual([
      null,
      2,
      2,
      1,
    ]);
  });

  it("narrows to the chosen project, and adds up the rest as Others past five", () => {
    const h = history(8);
    const one = trendSeries(h, "openPrs", trendProjects(h, projects(8), "p3"));
    expect(one.lines.map((l) => l.id)).toEqual(["p3"]);
    const all = trendSeries(h, "openPrs", trendProjects(h, projects(8), null));
    expect(all.lines).toHaveLength(6);
    expect(all.lines.at(-1)?.name).toBe("Others (3)");
    // The busiest five get lines of their own, in the list's order; colours stay with projects.
    expect(all.lines.slice(0, 5).map((l) => l.id)).toEqual(["p3", "p4", "p5", "p6", "p7"]);
    const again = trendSeries(h, "issues", trendProjects(h, projects(8), null));
    expect(again.lines.map((l) => l.colorClass)).toEqual(all.lines.map((l) => l.colorClass));
  });

  it("leaves a line without a trend series (work without a project) out of Others", () => {
    const h = history(2);
    const picked = trendProjects(
      h,
      [...projects(2), { projectId: "no-project", name: "Without a project" }],
      null,
    );
    expect(picked.others).toEqual([]);
    expect(picked.drawn.map((p) => p.projectId)).toEqual(["p0", "p1"]);
  });

  it("knows when history starts today", () => {
    const fresh = dashboardScenario("fresh").history(30);
    expect(knownDays(fresh)).toBe(1);
    expect(knownDays(history(2))).toBe(3);
  });

  it("breaks the line at a gap", () => {
    expect(segments([1, 2, null, 4, null, null, 7]).map((s) => s.map((p) => p.i))).toEqual([
      [0, 1],
      [3],
      [6],
    ]);
  });
});

describe("the page", () => {
  it("keeps every item's key unique in the seeded scenario", () => {
    const ids = rich().map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("lists every project with its figures and every item, gauges on each row", async () => {
    await page();
    await waitFor(() => expect(rows()).toHaveLength(rich().length));
    // Five projects, and the line for work without a project (a backend's spending cap).
    expect(screen.getAllByTestId("project-line")).toHaveLength(6);
    // Gauges only on merge decisions whose files are read; a row still reading shows a
    // placeholder; the other rows get one quiet cell of the same size.
    const merges = rich().filter((i) => i.assessment.confidence !== null);
    const reading = merges.filter((i) => i.filesReading).length;
    expect(screen.getAllByRole("img", { name: /^Merge confidence/ }).length).toBe(
      merges.length - reading,
    );
    expect(screen.getAllByTestId("scores-pending")).toHaveLength(reading);
    expect(screen.getAllByTestId("not-a-merge")).toHaveLength(rich().length - merges.length);
    expect(screen.getByTestId("trend-strip")).toBeTruthy();
    expect(screen.getByTestId("scale-legend").textContent).toContain("Safe");
  });

  it("lists a project's open issues from its figure, and leaves the others as they were", async () => {
    await page();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const line = (id: string) =>
      screen
        .getAllByTestId("project-line")
        .find((l) => l.getAttribute("data-project") === id) as HTMLElement;
    fireEvent.click(within(line("p-storefront")).getByRole("button", { name: /Open issues/ }));
    const issues = await screen.findByTestId("issue-rows");
    expect(within(issues).getAllByRole("listitem")).toHaveLength(3);
    expect(issues.textContent).toContain("Checkout button jumps on slow networks");
    // Another project's figure never makes this one say "no items match".
    expect(screen.queryByText("No items match the filters.")).toBeNull();
    expect(rows().some((r) => r.getAttribute("data-item")?.startsWith("pr:p-billing"))).toBe(true);
  });

  it("sends an approval it can't decide to the inbox, and says why", async () => {
    await page();
    const row = (await screen.findByText(/Write ~\/.ssh\/config/)).closest("li") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(row).getByRole("button", { name: "Open in Inbox" })).toBeTruthy();
    expect(within(row).getByTestId("row-note").textContent).toMatch(/Not approved from here/);
  });

  it("says history starts today on a fresh install", async () => {
    await page("fresh");
    // Once beside the controls (wide) and once above the charts (narrow).
    expect((await screen.findAllByText(/History starts today/)).length).toBeGreaterThan(0);
  });

  it("filters a project by a figure, and clears it with a second click", async () => {
    await page();
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const store = screen
      .getAllByTestId("project-line")
      .find((l) => l.getAttribute("data-project") === "p-storefront");
    const failing = within(store as HTMLElement).getByRole("button", { name: /Failing/ });
    fireEvent.click(failing);
    const inStore = () =>
      rows().filter(
        (r) =>
          r.getAttribute("data-item")?.includes("p-storefront") ||
          r.getAttribute("data-item")?.startsWith("inbox:"),
      );
    await waitFor(() => expect(failing.getAttribute("aria-pressed")).toBe("true"));
    expect(
      rows().filter((r) => r.getAttribute("data-item")?.startsWith("pr:p-storefront")),
    ).toHaveLength(1);
    fireEvent.click(failing);
    await waitFor(() => expect(failing.getAttribute("aria-pressed")).toBe("false"));
    expect(inStore().length).toBeGreaterThan(1);
  });

  it("collapses and expands every project, resets filters, and keeps it all per browser", async () => {
    await page();
    await waitFor(() => expect(rows().length).toBe(rich().length));
    fireEvent.click(screen.getByRole("button", { name: /Collapse all/ }));
    await waitFor(() => expect(rows()).toHaveLength(0));
    const saved = JSON.parse(localStorage.getItem(DASHBOARD_VIEW_STORAGE_KEY) ?? "{}");
    expect(Object.values(saved.state.folded).every(Boolean)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Expand all/ }));
    await waitFor(() => expect(rows()).toHaveLength(rich().length));
    fireEvent.change(screen.getByLabelText("Search the dashboard"), {
      target: { value: "saved carts" },
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /Reset filters/ }));
    await waitFor(() => expect(rows()).toHaveLength(rich().length));
  });

  it("unfolds a row into the brief and both breakdowns", async () => {
    await page();
    const title = await screen.findByText("Fix token refresh race in checkout");
    fireEvent.click(title);
    const details = await screen.findByTestId("item-details");
    expect(within(details).getByText(/Objective:/)).toBeTruthy();
    expect(
      within(details).getByRole("region", { name: "Merge confidence breakdown" }),
    ).toBeTruthy();
    expect(within(details).getByRole("region", { name: "Risk breakdown" })).toBeTruthy();
    expect(within(details).getByText(/For head/)).toBeTruthy();
  });

  it("asks before a merge, showing the head, the checks and the scores, and sends that head", async () => {
    const api = mockDashboardApi(dashboardScenario("rich"));
    const act = vi.spyOn(api, "act");
    await page(api);
    const row = (await screen.findByText("Document the export command")).closest(
      "li",
    ) as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Merge" }));
    const dialog = await screen.findByTestId("merge-confirm");
    const item = rich().find((i) => i.id === "pr:p-notes:15") as DashboardItem;
    expect(dialog.textContent).toContain(item.pr?.headSha?.slice(0, 12));
    expect(dialog.textContent).toContain("Checks: 6 of 6 passed");
    expect(within(dialog).getByRole("img", { name: /^Merge confidence \d+/ })).toBeTruthy();
    // Nothing to acknowledge: the plain confirm.
    expect(within(dialog).queryByTestId("merge-acks")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await waitFor(() =>
      expect(act).toHaveBeenCalledWith({
        itemId: "pr:p-notes:15",
        action: "merge",
        head: item.pr?.headSha,
        // What the dialog showed: the server refuses the merge if it moved.
        seen: item.pr?.fingerprint,
      }),
    );
  });

  it.each([
    ["Fix token refresh race in checkout", "pr:p-storefront:142", ["protected_files"]],
    ["Add CSV export for invoices", "pr:p-billing:79", ["untrusted_author"]],
  ])(
    "asks %s's merge to acknowledge each reason first, and sends what was acknowledged",
    async (title, id, ids) => {
      const api = mockDashboardApi(dashboardScenario("rich"));
      const act = vi.spyOn(api, "act");
      await page(api);
      const row = (await screen.findByText(title)).closest("li") as HTMLElement;
      fireEvent.click(within(row).getByRole("button", { name: "Merge…" }));
      const dialog = await screen.findByTestId("merge-confirm");
      const item = rich().find((i) => i.id === id) as DashboardItem;
      const boxes = within(within(dialog).getByTestId("merge-acks")).getAllByRole("checkbox");
      expect(boxes).toHaveLength(ids.length);
      for (const ack of item.mergeAcknowledgements ?? []) {
        expect(dialog.textContent).toContain(ack.reason);
        expect(within(dialog).getByLabelText(ack.confirm)).toBeTruthy();
      }
      const merge = screen.getByRole("button", { name: "Merge" }) as HTMLButtonElement;
      expect(merge.disabled).toBe(true);
      fireEvent.click(merge);
      expect(act).not.toHaveBeenCalled();
      for (const box of boxes) fireEvent.click(box);
      expect(merge.disabled).toBe(false);
      fireEvent.click(merge);
      await waitFor(() =>
        expect(act).toHaveBeenCalledWith({
          itemId: id,
          action: "merge",
          head: item.pr?.headSha,
          seen: item.pr?.fingerprint,
          acknowledged: ids,
        }),
      );
    },
  );

  it("gives an upstream sync the owner's decision, never a merge", async () => {
    await page();
    const row = (await screen.findByText("Upstream sync 2026-11-28")).closest("li") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "Merge" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Decide" }));
    const dialog = await screen.findByTestId("sync-decision");
    expect(dialog.textContent).toContain("never merged from the dashboard");
    expect(within(dialog).queryByRole("button", { name: /^Merge/ })).toBeNull();
  });

  it("shows the recommendation before taking it, and sends exactly that option", async () => {
    const api = mockDashboardApi(dashboardScenario("rich"));
    const act = vi.spyOn(api, "act");
    await page(api);
    const row = (await screen.findByText(/Ship the holiday banner/)).closest("li") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Take recommendation" }));
    const dialog = await screen.findByTestId("recommendation-confirm");
    // Every option, the recommended one marked, so what is declined is in view.
    const options = within(dialog)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(options.length).toBeGreaterThan(1);
    expect(options.find((o) => o?.includes("Ship now (Recommended)"))).toContain("this is sent");
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    await waitFor(() =>
      expect(act).toHaveBeenCalledWith({
        itemId: "inbox:q-banner",
        action: "take_recommendation",
        recommendation: "Ship now (Recommended)",
      }),
    );
  });

  it("says when there are no projects, when all is clear, and when it can't load", async () => {
    const { unmount } = await page("empty");
    expect(await screen.findByText("No projects yet")).toBeTruthy();
    unmount();
    const clear = await page("clear");
    expect(await screen.findByText("All clear")).toBeTruthy();
    clear.unmount();
    const failing = mockDashboardApi();
    failing.rollup = () => Promise.reject(new ApiRequestError(500, "boom", "The server fell over"));
    await page(failing);
    expect(await screen.findByText("The dashboard couldn't be loaded")).toBeTruthy();
    expect(screen.getByText("The server fell over")).toBeTruthy();
  });

  it("shows skeleton rows while loading", async () => {
    const slow = mockDashboardApi();
    slow.rollup = () => new Promise(() => {});
    await page(slow);
    expect(await screen.findByTestId("dashboard-loading")).toBeTruthy();
  });

  it("pages a large set: 10 projects, 400 items, 100 rows at a time in the flat view", async () => {
    useDashboardView.setState({ view: "all", trendOpen: false });
    await page("large");
    await waitFor(() => expect(rows()).toHaveLength(100));
    const more = screen.getByRole("button", { name: "Show 100 more of 300" });
    fireEvent.click(more);
    await waitFor(() => expect(rows()).toHaveLength(200));
    useDashboardView.setState({ view: "project" });
    await waitFor(() => expect(screen.getAllByTestId("project-line")).toHaveLength(10));
  });
});

describe("the sidebar entry", () => {
  it("counts what needs you", async () => {
    renderWithClient(<DashboardNavRow />, clientWith("rich"), { withRouter: true });
    const badge = await screen.findByTestId("dashboard-count");
    expect(badge.textContent).toBe(`${rich().filter((i) => i.needsYou).length} waiting on you`);
  });

  it("shows no badge when nothing waits", async () => {
    // The count is answered when the test says so, inside React's update boundary: no sleeping.
    let answer: (count: { needsYou: number; total: number }) => void = () => {};
    const api = mockDashboardApi(dashboardScenario("clear"));
    api.count = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    renderWithClient(<DashboardNavRow />, clientWith(api), { withRouter: true });
    await screen.findByText("Dashboard");
    await act(async () => answer({ needsYou: 0, total: 0 }));
    expect(screen.queryByTestId("dashboard-count")).toBeNull();
  });

  it("puts Verification level with Dashboard, with the server's count in the same badge", async () => {
    const api = mockDashboardApi(dashboardScenario("clear"));
    api.verificationActiveCount = async () => ({ active: 2, releases: 1, syncs: 0 });
    renderWithClient(<DashboardNavRow />, clientWith(api), { withRouter: true });
    const badge = await screen.findByTestId("verification-count");
    expect(badge.textContent).toBe("2 in verification");
    expect(badge.getAttribute("title")).toBe("2 in verification");
    const row = screen.getByText("Verification").closest("a") as HTMLAnchorElement;
    const dashboard = screen.getByText("Dashboard").closest("a") as HTMLAnchorElement;
    // Siblings with the same classes: no child group, no extra indent.
    expect(row.parentElement).toBe(dashboard.parentElement);
    expect(row.className).toBe(dashboard.className);
  });

  it("shows no Verification badge at 0", async () => {
    let answer: (count: VerificationActiveCount) => void = () => {};
    const api = mockDashboardApi(dashboardScenario("clear"));
    api.verificationActiveCount = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    renderWithClient(<DashboardNavRow />, clientWith(api), { withRouter: true });
    await screen.findByText("Verification");
    await act(async () => answer({ active: 0, releases: 0, syncs: 0 }));
    expect(screen.queryByTestId("verification-count")).toBeNull();
  });
});
