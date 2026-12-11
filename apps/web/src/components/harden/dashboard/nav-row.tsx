import { LayoutDashboard, ShieldCheck } from "lucide-react";
import { NavRow } from "@/components/shell/sidebar/nav-row";
import { useDashboardCount, useDashboardLive } from "./use-dashboard";

/**
 * The sidebar's Dashboard entry, above the Inbox, followed by the Verification entry at the same
 * level. Dashboard shows how many items wait on you across projects (the server's `needsYou`, the
 * same definition the page counts), asked every minute and again a few seconds after an event
 * that can change it.
 */
export function DashboardNavRow() {
  useDashboardLive();
  const { data } = useDashboardCount();
  const count = data?.needsYou ?? 0;
  return (
    <>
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
      {/* The Verification page: a top-level row directly below Dashboard, its icon level with
          Dashboard's. Each row matches its own path exactly, so only one of the two is active. */}
      <NavRow href="/dashboard/verification" link={{ to: "/dashboard/verification" }}>
        <ShieldCheck className="size-4 text-muted-foreground" />
        <span className="flex-1">Verification</span>
      </NavRow>
    </>
  );
}
