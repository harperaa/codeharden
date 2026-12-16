import type {
  HardenSandboxesSettingsView,
  Session,
  SetHardenSandboxesSettings,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HardenComputeSection } from "@/components/harden/sandboxes/compute-section";
import { startedOverText } from "@/components/harden/sandboxes/ledger-notice";
import { SandboxesPage } from "@/components/harden/sandboxes/page";
import { RunsOnSessionPicker } from "@/components/harden/sandboxes/runs-on-picker";
import { spendText } from "@/components/harden/sandboxes/spend-rows";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockSpend, withSpendingCap } from "@/lib/api/mock/harden-compute";
import {
  MOCK_PLACE_DOCKER,
  MOCK_PLACE_HERE,
  mockCloudPlace,
  mockPlacements,
  mockSessionHere,
} from "@/lib/api/mock/harden-placements";
import { mockHardenSandboxesApi, mockSandboxBackendInfo } from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * Cloud sandboxes phase C4 over the mock client with fixed answers: the live list's usage,
 * estimated cost, stop reason and live figures; the spending cap on the Sandboxes page (and
 * another device's limits); the picker at the spending cap and the concurrency cap; a ledger
 * that can't be read; and the Usage page's compute section.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
beforeEach(() => vi.clearAllMocks());

type Api = CodeDenClient["hardenSandboxes"];

function clientWith(api: Partial<Api> = {}): CodeDenClient {
  const client = createMockClient();
  return { ...client, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } };
}

async function page(client: CodeDenClient) {
  renderWithClient(<SandboxesPage />, client, { withRouter: true });
  return screen.findByTestId("harden-sandboxes");
}

describe("the live list", () => {
  it("shows each sandbox's usage and estimated cost, why it stopped, and live figures", async () => {
    const stats = vi.fn<Api["stats"]>();
    const base = mockHardenSandboxesApi();
    stats.mockImplementation(base.stats);
    await page(clientWith({ stats }));
    const rows = await screen.findAllByTestId("sandbox-row");
    const running = within(rows[0] as HTMLElement);
    expect(running.getByTestId("sandbox-row-usage").textContent).toBe("2 h 5 min · CPU 18 min");
    expect(running.getByTestId("sandbox-row-cost").textContent).toBe("≈ $0.31");
    expect(running.getByText("Cost (est.)")).toBeTruthy();
    await waitFor(() =>
      expect(running.getByTestId("sandbox-row-stats").textContent).toBe(
        "Load 0.64 · 1.2 GB of 4.0 GB memory · disk 3.0 GB of 20 GB",
      ),
    );
    const stopped = within(rows[1] as HTMLElement);
    expect(stopped.getByTestId("sandbox-row-stopped").textContent).toBe(
      "Stopped while idle; the next message wakes it",
    );
    expect(stopped.queryByTestId("sandbox-row-stats")).toBeNull();
    // Only the running one is asked: a stopped sandbox is never woken to read it.
    expect(stats.mock.calls.map(([id]) => id)).toEqual(["s-login", "s-readme"]);
  });
});

describe("the spending cap", () => {
  it("shows the month against the cap and saves a new cap", async () => {
    const base = mockHardenSandboxesApi();
    const saveSettings = vi.fn<Api["saveSettings"]>(base.saveSettings);
    await page(clientWith({ ...base, saveSettings }));
    const backend = within(await screen.findByTestId("sandbox-backend-fake-sandbox"));
    await waitFor(() =>
      expect(backend.getByTestId("sandbox-spend").textContent).toBe(
        "$6.42 of $20.00 this month (estimated)",
      ),
    );
    const cap = backend.getByLabelText("Monthly spending cap in dollars") as HTMLInputElement;
    expect(cap.value).toBe("20");
    fireEvent.change(cap, { target: { value: "5" } });
    fireEvent.blur(cap);
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    const sent = saveSettings.mock.calls.at(-1)?.[0] as SetHardenSandboxesSettings;
    expect(sent.backends["fake-sandbox"]?.monthlyCapUsd).toBe(5);
    await waitFor(() =>
      expect(backend.getByTestId("sandbox-spend").getAttribute("data-state")).toBe("reached"),
    );
    expect(backend.getByTestId("sandbox-spend-reason").textContent).toContain(
      "reached its monthly spending cap",
    );
  });

  it("takes a cap below $1, in cents, as the settings contract does (the verification, N6)", async () => {
    const base = mockHardenSandboxesApi();
    const saveSettings = vi.fn<Api["saveSettings"]>(base.saveSettings);
    await page(clientWith({ ...base, saveSettings }));
    const backend = within(await screen.findByTestId("sandbox-backend-fake-sandbox"));
    const cap = backend.getByLabelText("Monthly spending cap in dollars") as HTMLInputElement;
    fireEvent.change(cap, { target: { value: "0.01" } });
    fireEvent.blur(cap);
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    const sent = saveSettings.mock.calls.at(-1)?.[0] as SetHardenSandboxesSettings;
    expect(sent.backends["fake-sandbox"]?.monthlyCapUsd).toBe(0.01);
    expect(cap.value).toBe("0.01");
  });

  it("says another device can only lower it", async () => {
    const base = mockHardenSandboxesApi();
    const settings = async (): Promise<HardenSandboxesSettingsView> => ({
      ...(await base.settings()),
      remote: true,
    });
    await page(clientWith({ ...base, settings }));
    const backend = within(await screen.findByTestId("sandbox-backend-fake-sandbox"));
    expect(
      backend.getAllByText(/From another device it can only be lowered/).length,
    ).toBeGreaterThan(0);
  });

  it("names a run that can't be counted, and books it at the figure entered on this computer", async () => {
    const base = mockHardenSandboxesApi();
    const run = {
      runId: "old-box:run",
      sandbox: "old-box",
      startedAt: "2026-11-02T09:00:00.000Z",
      endedAt: "2026-11-02T10:00:00.000Z",
    };
    const status: Api["status"] = async () => {
      const s = await base.status();
      return {
        ...s,
        backends: s.backends.map((b) => ({
          ...b,
          spend: {
            ...mockSpend(20),
            monthUsd: null,
            state: "unknown" as const,
            reason: "A run of old-box on Scripted sandboxes can't be priced or bounded",
            uncountableRun: run,
          },
        })),
      };
    };
    const settleRun = vi.fn<Api["settleRun"]>(async () => mockSpend(20));
    await page(clientWith({ ...base, status, settleRun }));
    const backend = within(await screen.findByTestId("sandbox-backend-fake-sandbox"));
    const row = within(await backend.findByTestId("sandbox-settle-run"));
    const field = row.getByLabelText("What the run of old-box cost in dollars") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "1.25" } });
    fireEvent.blur(field);
    fireEvent.click(row.getByRole("button", { name: "Book it" }));
    await waitFor(() =>
      expect(settleRun).toHaveBeenCalledWith({
        backend: "fake-sandbox",
        runId: "old-box:run",
        amountUsd: 1.25,
      }),
    );
  });

  it("reports a ledger that can't be read, and starts a new one from this computer", async () => {
    const base = mockHardenSandboxesApi();
    const startNewLedger = vi.fn<Api["startNewLedger"]>(async () => ({
      ledger: { state: "ok", reason: null },
      readable: false,
      carried: [],
    }));
    const status: Api["status"] = async () => ({
      ...(await base.status()),
      ledger: {
        state: "unreadable",
        reason: "The compute ledger harden-sandboxes.db can't be read (file is not a database)",
      },
    });
    await page(clientWith({ ...base, status, startNewLedger }));
    const notice = await screen.findByTestId("sandbox-ledger-problem");
    expect(notice.textContent).toContain("can't be read");
    expect(notice.textContent).toContain("nothing is counted as zero");
    fireEvent.click(within(notice).getByTestId("sandbox-ledger-start-over"));
    // Review M11: it asks first, and says plainly what happens to this month's cap.
    const confirm = await screen.findByTestId("sandbox-ledger-confirm");
    expect(confirm.textContent).toContain("carried into the new ledger");
    expect(confirm.textContent).toContain("counts from $0 again");
    expect(startNewLedger).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByTestId("sandbox-ledger-confirm-start"));
    await waitFor(() => expect(startNewLedger).toHaveBeenCalled());
  });

  it("says what a new ledger carried over, or that the cap counts from $0 again", () => {
    const ledger = { state: "ok" as const, reason: null };
    expect(startedOverText({ ledger, readable: false, carried: [] })).toContain(
      "counts from $0 again",
    );
    expect(
      startedOverText({
        ledger,
        readable: true,
        carried: [{ backend: "fake-sandbox", monthUsd: 4.2 }],
      }),
    ).toContain("($4.20, estimated) was carried");
  });

  it("shows the waiting stop, and that another device can only lower the limits", async () => {
    const base = mockHardenSandboxesApi();
    const settings = async (): Promise<HardenSandboxesSettingsView> => ({
      ...(await base.settings()),
      remote: true,
    });
    await page(clientWith({ ...base, settings }));
    const backend = within(await screen.findByTestId("sandbox-backend-fake-sandbox"));
    expect(backend.getByText("Stop when waiting on you (minutes)")).toBeTruthy();
    expect((backend.getByTestId("sandbox-waiting-stop") as HTMLInputElement).value).toBe("5");
    // At once, idle stop, waiting stop, spending cap, warning: each says it.
    expect(
      backend.getAllByText(/From another device it can only be lowered/).length,
    ).toBeGreaterThan(4);
  });

  it("labels a month that counts runs still going at their most", () => {
    expect(spendText({ ...mockSpend(20), liveBound: true })).toContain(
      "estimated, runs still going at most",
    );
    expect(spendText(mockSpend(20))).toContain("(estimated)");
  });
});

describe("the picker", () => {
  const cloud = mockCloudPlace(mockSandboxBackendInfo());

  it("shows the spending cap from the server, disabled with its reason", async () => {
    const capped = withSpendingCap(cloud, mockSpend(5));
    const sessionPlacement: Api["sessionPlacement"] = async (sessionId) => ({
      place: mockSessionHere(sessionId),
      next: mockPlacements([MOCK_PLACE_HERE, MOCK_PLACE_DOCKER, capped]),
      pageDefault: "local",
    });
    const session = { id: "s-1", projectId: "p-storefront", role: "agent" } as Session;
    renderWithClient(<RunsOnSessionPicker session={session} />, clientWith({ sessionPlacement }), {
      withRouter: true,
    });
    fireEvent.keyDown(await screen.findByTestId("runs-on-trigger"), { key: "Enter" });
    const item = within(await screen.findByTestId(`runs-on-place-${cloud.backend}`));
    expect(item.getByText(/reached its monthly spending cap/)).toBeTruthy();
    expect(item.getAllByRole("menuitem")[0]?.getAttribute("aria-disabled")).toBe("true");
    expect(item.getByTestId(`runs-on-fix-${cloud.backend}`).textContent).toBe(
      "Settings › Sandboxes",
    );
  });
});

describe("the Usage page's compute section", () => {
  it("lists compute per session, project and source, labelled estimated", async () => {
    renderWithClient(
      <HardenComputeSection query={{ from: "2026-11-01", to: "2026-11-28" }} />,
      clientWith(),
    );
    const section = within(await screen.findByTestId("harden-compute"));
    expect(section.getByText("estimated from reported usage and list prices")).toBeTruthy();
    expect(section.getByTestId("harden-compute-total").textContent).toBe("≈ $6.42");
    const lines = section.getAllByTestId("harden-compute-line");
    expect(lines.map((l) => l.textContent)).toEqual([
      "Fix the flaky checkout test39 h 30 min≈ $3.81live",
      "Fix login redirect24 h≈ $2.49",
      "Add CSV export124 min≈ $0.12",
    ]);
    fireEvent.click(section.getByRole("tab", { name: "Started by" }));
    expect(section.getAllByTestId("harden-compute-line").map((l) => l.textContent)).toEqual([
      "You410 h≈ $4.10live",
      "Factory23 h 54 min≈ $2.32",
    ]);
  });

  it("is hidden when no sandbox ran in the range", async () => {
    const compute: Api["compute"] = async (query) => ({
      query,
      ledger: { state: "ok", reason: null },
      totalUsd: 0,
      estimated: true,
      bySession: [],
      byProject: [],
      bySource: [],
    });
    const { container } = renderWithClient(
      <HardenComputeSection query={{ from: "2026-11-01", to: "2026-11-28" }} />,
      clientWith({ compute }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector("[data-testid=harden-compute]")).toBeNull();
  });
});
