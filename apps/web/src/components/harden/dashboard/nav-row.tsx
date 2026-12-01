import { LayoutDashboard } from "lucide-react";
import { NavRow } from "@/components/shell/sidebar/nav-row";
import { useDashboardCount, useDashboardLive } from "./use-dashboard";

/**
 * The sidebar's Dashboard entry, above the Inbox, with how many items wait on you across
 * projects (the server's `needsYou`, the same definition the page counts). Asked every minute
 * and again a few seconds after an event that can change it.
 */
export function DashboardNavRow() {
  useDashboardLive();
  const { data } = useDashboardCount();
  const count = data?.needsYou ?? 0;
  return (
    <NavRow href="/dashboard" link={{ to: "/dashboard" }}>
      <LayoutDashboard className="size-4 text-muted-foreground" />
      <span className="flex-1">Dashboard</span>
      {count > 0 && (
        <span
          className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-sidebar-accent px-1.5 text-3xs font-semibold text-sidebar-foreground tabular-nums"
          title={`${count} waiting on you`}
          data-testid="dashboard-count"
        >
          {count}
          <span className="sr-only"> waiting on you</span>
        </span>
      )}
    </NavRow>
  );
}
