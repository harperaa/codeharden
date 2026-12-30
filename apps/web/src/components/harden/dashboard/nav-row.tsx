import { LayoutDashboard, ShieldCheck } from "lucide-react";
import { NavRow } from "@/components/shell/sidebar/nav-row";
import { useDashboardCount, useDashboardLive, useVerificationActiveCount } from "./use-dashboard";

/** A sidebar row's count badge; nothing at 0. `label` follows the number ("3 waiting on you"). */
function CountBadge({ count, label, testId }: { count: number; label: string; testId: string }) {
  if (count <= 0) return null;
  return (
    <span
      className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-sidebar-accent px-1.5 text-3xs font-semibold text-sidebar-foreground tabular-nums"
      title={`${count} ${label}`}
      data-testid={testId}
    >
      {count}
      <span className="sr-only"> {label}</span>
    </span>
  );
}

/**
 * The sidebar's Dashboard entry, above the Inbox, followed by the Verification entry at the same
 * level. Dashboard shows how many items wait on you across projects (the server's `needsYou`, the
 * same definition the page counts); Verification shows how many pull requests, releases and
 * upstream syncs are in verification right now. Both are asked every minute and again a few seconds after an event that can change
 * them.
 */
export function DashboardNavRow() {
  useDashboardLive();
  const { data } = useDashboardCount();
  const { data: verification } = useVerificationActiveCount();
  return (
    <>
      <NavRow href="/dashboard" link={{ to: "/dashboard" }}>
        <LayoutDashboard className="size-4 text-muted-foreground" />
        <span className="flex-1">Dashboard</span>
        <CountBadge count={data?.needsYou ?? 0} label="waiting on you" testId="dashboard-count" />
      </NavRow>
      {/* The Verification page: a top-level row directly below Dashboard, its icon level with
          Dashboard's. Each row matches its own path exactly, so only one of the two is active. */}
      <NavRow href="/dashboard/verification" link={{ to: "/dashboard/verification" }}>
        <ShieldCheck className="size-4 text-muted-foreground" />
        <span className="flex-1">Verification</span>
        <CountBadge
          count={verification?.active ?? 0}
          label="in verification"
          testId="verification-count"
        />
      </NavRow>
    </>
  );
}
