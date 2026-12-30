import { Blocks, ChartColumnBig, Settings } from "lucide-react";
import { StatusDot } from "@/components/common/status-dot";
import { DevServersNavRow } from "@/components/harden/dev-servers/nav-row";
import { isMockMode } from "@/lib/api";
import { useCliUpdates } from "@/lib/cli-updates";
import { runnerStatusText } from "@/lib/runner-status";
import { useConnectionStore } from "@/stores/connection";
import { NavRow } from "./nav-row";

/** Problems with the connection to the server or the runner; nothing while all is well. */
export function ConnectionStatus({ compact = false }: { compact?: boolean }) {
  const runner = useConnectionStore((s) => s.runner);
  const socket = useConnectionStore((s) => s.socket);
  const status = runnerStatusText(socket, runner);
  if (!status) return null;
  return (
    <div
      role="status"
      title={status.detail}
      className="flex min-h-8 min-w-0 items-center gap-2.5 px-2.5 text-xs text-muted-foreground"
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <StatusDot tone={status.tone} />
      </span>
      <span className={compact ? "sr-only" : "truncate"}>{status.label}</span>
    </div>
  );
}

/** The places that aren't about one project: what agents can do, what they cost, and settings. */
export function SidebarFooter() {
  const { count } = useCliUpdates();
  return (
    <div className="flex flex-col gap-px border-t border-sidebar-border px-3 py-2">
      <ConnectionStatus />
      <NavRow href="/agents" link={{ to: "/agents" }}>
        <Blocks className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">Skills and tools</span>
      </NavRow>
      <NavRow href="/reports" link={{ to: "/reports" }}>
        <ChartColumnBig className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">Usage</span>
      </NavRow>
      <DevServersNavRow />
      <NavRow
        href="/settings"
        link={{
          to: "/settings/$section",
          params: { section: count > 0 ? "providers" : "general" },
        }}
        exact={false}
      >
        <Settings className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">Settings</span>
        {count > 0 && (
          <span className="shrink-0 text-xs text-status-waiting">
            {count} update{count === 1 ? "" : "s"}
          </span>
        )}
        {isMockMode && <span className="shrink-0 text-xs text-muted-foreground">Mock</span>}
      </NavRow>
    </div>
  );
}
