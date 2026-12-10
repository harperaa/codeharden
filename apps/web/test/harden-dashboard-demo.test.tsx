import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { parseSync } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DASHBOARD_DEMO_STORAGE_KEY,
  useDashboardDemo,
} from "@/components/harden/dashboard/demo-state";
import { DashboardPage } from "@/components/harden/dashboard/page";
import type { DashboardApi } from "@/lib/api/harden-dashboard-api";
import { createMockClient } from "@/lib/api/mock";
import { mockDashboardApi } from "@/lib/api/mock/harden-dashboard";
import { dashboardScenario } from "@/lib/api/mock/harden-dashboard-scenario";
import { renderWithClient } from "./utils";

/**
 * The Dev preview's demo data: offered only by a server that runs with the Fake provider,
 * switched on and off in this browser, acting on the seeded scenario only, and loaded on demand
 * (never reachable from the entry or the page through a static import).
 */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

beforeEach(() => {
  localStorage.clear();
  useDashboardDemo.setState({ on: false });
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

/** The server's Dashboard: empty (as in a fresh Dev preview), with or without the Fake provider. */
function serverApi(fake: boolean): DashboardApi {
  const base = mockDashboardApi(dashboardScenario("empty"));
  return {
    ...base,
    rollup: async () => ({
      ...(await base.rollup()),
      ...(fake ? { devPreview: true as const } : {}),
    }),
  };
}

function page(api: DashboardApi) {
  return renderWithClient(
    <DashboardPage />,
    { ...createMockClient(), dashboard: api },
    {
      withRouter: true,
    },
  );
}

describe("the Dev preview's demo data", () => {
  it("is never offered by a server without the Fake provider", async () => {
    page(serverApi(false));
    expect(await screen.findByText("No projects yet")).toBeTruthy();
    expect(screen.queryByTestId("dashboard-dev-banner")).toBeNull();
    // Whatever this browser kept: without the Fake provider it is the real page.
    useDashboardDemo.setState({ on: true });
    expect(screen.queryByTestId("dashboard-demo-bar")).toBeNull();
  });

  it("shows the seeded scenario on a click, acts on it only, and goes back", async () => {
    const api = serverApi(true);
    const act = vi.spyOn(api, "act");
    page(api);
    const banner = await screen.findByTestId("dashboard-dev-banner");
    expect(banner.textContent).toContain("Development preview: no real work here yet.");
    fireEvent.click(within(banner).getByRole("button", { name: "Show demo data" }));
    expect(await screen.findByTestId("dashboard-demo-bar")).toBeTruthy();
    expect(await screen.findByText("Document the export command")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(DASHBOARD_DEMO_STORAGE_KEY) ?? "{}").state.on).toBe(
      true,
    );

    // A merge in the demo: the confirm says so, and nothing reaches the server.
    const row = screen.getByText("Document the export command").closest("li") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Merge" }));
    const note = await screen.findByTestId("demo-note");
    expect(note.textContent).toBe("Demo data: nothing real will change.");
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(screen.queryByText("Document the export command")).toBeNull());
    expect(act).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back to real data" }));
    expect(await screen.findByTestId("dashboard-dev-banner")).toBeTruthy();
    expect(screen.queryByTestId("dashboard-demo-bar")).toBeNull();
  });

  it("says no real work is here only when that is true", async () => {
    const base = mockDashboardApi(dashboardScenario("rich"));
    page({
      ...base,
      rollup: async () => ({ ...(await base.rollup()), devPreview: true as const }),
    });
    const banner = await screen.findByTestId("dashboard-dev-banner");
    // A preview's home can hold real projects: then it says the buttons act on them.
    expect(banner.textContent).toContain(
      "Development preview: these projects are real; Merge and the other buttons act on them and on GitHub.",
    );
    expect(banner.textContent).not.toContain("no real work");
  });

  it("opens straight on the demo with ?demo=1", async () => {
    window.history.replaceState(null, "", "/dashboard?demo=1");
    page(serverApi(true));
    expect(await screen.findByTestId("dashboard-demo-bar")).toBeTruthy();
  });
});

describe("the demo scenario stays out of the way", () => {
  const root = resolve(import.meta.dirname, "..");
  const src = resolve(root, "src");
  const EXT = [".ts", ".tsx", ".js", ".mjs"];

  const resolveLocal = (from: string, spec: string): string | null => {
    const bare = spec.split("?")[0] ?? spec;
    const base = bare.startsWith("@/") ? resolve(src, bare.slice(2)) : resolve(dirname(from), bare);
    const found = [
      base,
      ...EXT.map((e) => base + e),
      ...EXT.map((e) => resolve(base, `index${e}`)),
    ].find((c) => EXT.some((e) => c.endsWith(e)) && existsSync(c));
    return found ?? null;
  };

  /**
   * Every local file a module reaches through static imports (no types, no `import()`). The
   * mock client (`lib/api/mock/index.ts`) is followed too: `lib/api/index.tsx` imports it
   * statically, and builds drop its code but not its chunk placement, so a static path through
   * it would put the scenario in a chunk the entry preloads. It loads its Dashboard lazily
   * (`harden-dashboard-lazy.ts`) for that reason.
   */
  const reach = (start: string): Set<string> => {
    const seen = new Set<string>();
    const queue = [resolve(src, start)];
    while (queue.length) {
      const file = queue.shift() as string;
      const key = relative(src, file).replaceAll("\\", "/");
      if (seen.has(key)) continue;
      seen.add(key);
      const { program } = parseSync(file, readFileSync(file, "utf8"));
      for (const node of program.body as unknown as Array<{
        type: string;
        source?: { value: string } | null;
        importKind?: string;
        exportKind?: string;
      }>) {
        if (!node.source) continue;
        const typeOnly = node.importKind === "type" || node.exportKind === "type";
        const isImport =
          node.type === "ImportDeclaration" ||
          node.type === "ExportNamedDeclaration" ||
          node.type === "ExportAllDeclaration";
        const spec = node.source.value;
        if (!isImport || typeOnly || !(spec.startsWith(".") || spec.startsWith("@/"))) continue;
        const target = resolveLocal(file, spec);
        if (target) queue.push(target);
      }
    }
    return seen;
  };

  const DEMO = [
    "components/harden/dashboard/demo-view.tsx",
    "lib/api/mock/harden-dashboard-scenario.ts",
    "lib/api/mock/harden-dashboard-items.ts",
  ];

  it("is not in the entry chunk", () => {
    const entry = reach("main.tsx");
    expect(entry.has("router.tsx")).toBe(true);
    for (const file of DEMO) expect(entry.has(file), file).toBe(false);
  });

  it("is loaded only when demo data is asked for, not with the Dashboard page", () => {
    const pageGraph = reach("components/harden/dashboard/page.tsx");
    expect(pageGraph.has("components/harden/dashboard/demo-state.ts")).toBe(true);
    for (const file of DEMO) expect(pageGraph.has(file), file).toBe(false);
  });
});
