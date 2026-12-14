import type { HardenLiveSandbox, RunnerStats } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { useClient } from "@/lib/api";
import { sandboxesKey } from "./use-sandboxes";

const GB = 1024 ** 3;
const gb = (bytes: number) => `${(bytes / GB).toFixed(bytes < 10 * GB ? 1 : 0)} GB`;

/** "2 h 5 min", "40 min", "<1 min": a duration as the live list shows it. */
export function duration(ms: number | null): string {
  if (ms === null) return "—";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 && hours < 10 ? `${hours} h ${rest} min` : `${hours} h`;
}

/** "Ran 2 h 5 min · CPU 18 min": a sandbox's runs so far, from the compute ledger. */
export function usageText(sandbox: Pick<HardenLiveSandbox, "wallMs" | "activeCpuMs">): string {
  if (sandbox.wallMs === null) return "—";
  const cpu = sandbox.activeCpuMs === null ? "" : ` · CPU ${duration(sandbox.activeCpuMs)}`;
  return `${duration(sandbox.wallMs)}${cpu}`;
}

/** "Load 0.64 · 1.2 of 4.0 GB · disk 3.0 of 20 GB", or what couldn't be read. */
export function statsText(stats: RunnerStats): string {
  const parts: string[] = [];
  if (stats.load1 !== null) parts.push(`Load ${stats.load1.toFixed(2)}`);
  if (stats.memoryBytes !== null) {
    parts.push(
      stats.memoryLimitBytes
        ? `${gb(stats.memoryBytes)} of ${gb(stats.memoryLimitBytes)} memory`
        : `${gb(stats.memoryBytes)} memory`,
    );
  }
  if (stats.diskUsedBytes !== null && stats.diskTotalBytes) {
    parts.push(`disk ${gb(stats.diskUsedBytes)} of ${gb(stats.diskTotalBytes)}`);
  }
  if (parts.length === 0) return stats.reason ?? "Live figures aren't available";
  return parts.join(" · ");
}

/**
 * A running sandbox's live CPU, memory and disk (`harden.stats`, design §10.2): asked every
 * 15 s only while this row is on screen; a stopped sandbox is never asked (it would not wake).
 */
export function LiveStats({ sandbox }: { sandbox: HardenLiveSandbox }) {
  const client = useClient();
  const sessionId = sandbox.sessionId;
  const running = sandbox.state === "running" && !!sessionId && !sandbox.orphan;
  const stats = useQuery({
    queryKey: [...sandboxesKey, "stats", sessionId],
    queryFn: () => client.hardenSandboxes.stats(sessionId as string),
    enabled: running,
    refetchInterval: 15_000,
  });
  if (!running) return null;
  const view = stats.data;
  const text = !view
    ? "Reading live figures…"
    : view.stats
      ? statsText(view.stats)
      : (view.reason ?? "Live figures aren't available");
  return (
    <div className="mt-0.5 truncate text-2xs text-muted-foreground" data-testid="sandbox-row-stats">
      {text}
    </div>
  );
}
