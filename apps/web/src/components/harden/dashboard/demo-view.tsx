import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ClientProvider, useClient } from "@/lib/api";
import { mockDashboardApi } from "@/lib/api/mock/harden-dashboard";
import { dashboardScenario } from "@/lib/api/mock/harden-dashboard-scenario";
import { DashboardDemoContext } from "./demo-state";
import { DashboardView } from "./page";
import { createDemoDashboardView, DashboardViewContext } from "./view-state";

/**
 * The Dev preview's demo data (`docs/codeharden-dashboard.md`, "To look at it in Dev preview"):
 * the page over the mock client's seeded scenario (several made-up projects, every kind of item,
 * high and low scores, a trend with history). Loaded on demand, and only offered when the server
 * runs with the Fake provider. Every action works against the scenario in this browser exactly
 * as in the mock client: its own client and its own query cache, so nothing reaches the server
 * and nothing real is merged, answered or changed.
 */
export default function DemoView({ onExit }: { onExit: () => void }) {
  const real = useClient();
  const [client] = useState(() => ({
    ...real,
    dashboard: mockDashboardApi(dashboardScenario("rich")),
  }));
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  // Its own view, fresh each time and never kept: nothing chosen here reaches the real page.
  const [view] = useState(createDemoDashboardView);
  return (
    <ClientProvider client={client}>
      <QueryClientProvider client={queries}>
        <DashboardDemoContext.Provider value={true}>
          <DashboardViewContext.Provider value={view}>
            <DashboardView top={<DemoBar onExit={onExit} />} />
          </DashboardViewContext.Provider>
        </DashboardDemoContext.Provider>
      </QueryClientProvider>
    </ClientProvider>
  );
}

function DemoBar({ onExit }: { onExit: () => void }) {
  return (
    <div
      className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-primary/40 bg-primary/15 px-4 py-2 text-sm backdrop-blur"
      role="status"
      data-testid="dashboard-demo-bar"
    >
      <span className="rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">
        Demo data
      </span>
      <span className="text-muted-foreground">
        Made-up projects in this browser: every button works, nothing real changes.
      </span>
      <Button size="xs" variant="outline" className="ml-auto" onClick={onExit}>
        Back to real data
      </Button>
    </div>
  );
}
