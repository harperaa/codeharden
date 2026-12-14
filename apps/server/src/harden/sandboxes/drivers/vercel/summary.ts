import type {
  CloudNetworkPolicy,
  CloudSandboxState,
  CloudSandboxSummary,
} from "@codeden/contracts";
import { SANDBOX_LABELS } from "../../backend";
import type { CloudRunReport } from "../../driver";
import type { VercelPolicy, VercelRun, VercelSandboxInfo, VercelStatus } from "./port";

/** A Vercel status in the provider-neutral terms. */
export function stateOf(status: VercelStatus): CloudSandboxState {
  switch (status) {
    case "pending":
      return "creating";
    case "running":
      return "running";
    case "stopping":
    case "snapshotting":
      return "stopping";
    case "stopped":
      return "stopped";
    default:
      return "failed";
  }
}

const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

/** A sandbox as the Sandboxes page and the lifecycle see it; names, figures and labels only. */
export function summaryOf(info: VercelSandboxInfo): CloudSandboxSummary {
  const state = stateOf(info.status);
  const running = state === "running";
  const tags = info.tags;
  return {
    backend: "vercel-sandbox",
    name: info.name,
    recordId: tags[SANDBOX_LABELS.record] ?? null,
    sessionId: tags[SANDBOX_LABELS.session] ?? null,
    projectId: tags[SANDBOX_LABELS.project] ?? null,
    state,
    region: info.region,
    vcpus: info.vcpus,
    memoryMb: info.memoryMb,
    createdAt: new Date(info.createdAt).toISOString(),
    runStartedAt: running ? iso(info.statusUpdatedAt) : null,
    runExpiresAt: running ? iso(info.expiresAt) : null,
    usage: {
      activeCpuMs: info.totalActiveCpuMs,
      wallMs: info.totalDurationMs,
      ingressBytes: info.totalIngressBytes,
      egressBytes: info.totalEgressBytes,
    },
    // Vercel reports usage, not dollars: the compute ledger prices it.
    costUsd: null,
    costSource: "estimated",
    version: tags[SANDBOX_LABELS.version] ?? null,
    installId: tags[SANDBOX_LABELS.install] ?? null,
  };
}

/** Why a run ended, in the neutral words (`CloudRunReport.stopReason`). */
function reasonOf(reason: string | null): string | null {
  if (reason === null) return null;
  if (reason === "requested" || reason === "snapshot") return "stopped";
  return reason;
}

/**
 * A sandbox's finished runs with the usage Vercel reported for them ("only reported once the VM
 * is stopped"), oldest first. A run still going isn't one yet.
 */
export function runReports(runs: VercelRun[]): CloudRunReport[] {
  return runs
    .filter((r) => r.stoppedAt !== null && r.startedAt !== null && stateOf(r.status) !== "running")
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    .map((r) => ({
      startedAt: new Date(r.startedAt ?? 0).toISOString(),
      endedAt: new Date(r.stoppedAt ?? 0).toISOString(),
      usage: {
        activeCpuMs: r.activeCpuMs,
        wallMs: r.durationMs ?? Math.max(0, (r.stoppedAt ?? 0) - (r.startedAt ?? 0)),
        ingressBytes: r.ingressBytes,
        egressBytes: r.egressBytes,
      },
      costUsd: null,
      stopReason: reasonOf(r.stopReason),
    }));
}

/** The neutral policy in the SDK's terms: allow all, or exactly the hosts (none: deny all). */
export function policyOf(network: CloudNetworkPolicy): VercelPolicy {
  if (network.mode === "open") return "allow-all";
  return network.hosts.length === 0 ? "deny-all" : { allow: [...network.hosts] };
}
