import type { HardenSandboxBackendState } from "@codeden/contracts";
import { cn } from "@/lib/utils";

const LABELS: Record<HardenSandboxBackendState, string> = {
  off: "Off",
  not_set_up: "Not set up",
  available: "Available",
  signed_out: "Signed out",
  failed: "Test failed",
};

const TONES: Record<HardenSandboxBackendState, string> = {
  off: "bg-muted-foreground/40",
  not_set_up: "bg-status-waiting",
  available: "bg-status-done",
  signed_out: "bg-status-failed",
  failed: "bg-status-failed",
};

/** A backend's state as a dot and a word ("Available", "Signed out", …). */
export function SandboxStateBadge({
  state,
  detail,
}: {
  state: HardenSandboxBackendState;
  /** Shown after the word, e.g. the provider's version. */
  detail?: string | null;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" data-testid="sandbox-state">
      <span className={cn("size-2 shrink-0 rounded-full", TONES[state])} aria-hidden />
      <span className="font-medium">{LABELS[state]}</span>
      {detail && <span className="text-muted-foreground">· {detail}</span>}
    </span>
  );
}

/** A plain dot and word for Docker, from upstream's detect. */
export function DockerStateBadge({
  available,
  version,
}: {
  available: boolean;
  version: string | null;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" data-testid="sandbox-state">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          available ? "bg-status-done" : "bg-status-failed",
        )}
        aria-hidden
      />
      <span className="font-medium">{available ? "Available" : "Not available"}</span>
      {available && version && <span className="text-muted-foreground">· Engine {version}</span>}
    </span>
  );
}
