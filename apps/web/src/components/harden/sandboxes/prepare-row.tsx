import {
  type HardenSandboxBackendInfo,
  type HardenSandboxBackendStatus,
  hardenServingBuildLabel,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { SettingRow } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { sandboxSettingsKey } from "./use-sandboxes";

const prepareKey = (backend: string) => ["harden-sandboxes", "prepare", backend] as const;

function gb(bytes: number | null): string {
  return bytes === null ? "" : ` · ${(bytes / 1e9).toFixed(1)} GB`;
}

/**
 * A backend's runner image (design §5.4): the one it prepared, and "Prepare now" with its
 * progress, polled while it runs. A session's first start prepares too and shows here the same
 * way. Preparing bills a short run on a paid backend; it is offered once the backend is set up.
 */
export function RunnerImageRow({
  info,
  status,
}: {
  info: HardenSandboxBackendInfo;
  status: HardenSandboxBackendStatus | undefined;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const progress = useQuery({
    queryKey: prepareKey(info.backend),
    queryFn: () => client.hardenSandboxes.prepareStatus(info.backend),
    refetchInterval: (query) => (query.state.data?.state === "running" ? 2_000 : false),
  });
  const prepare = useMutation({
    mutationFn: () => client.hardenSandboxes.prepare(info.backend),
    onSuccess: (next) => queryClient.setQueryData(prepareKey(info.backend), next),
    onError: (e) =>
      toast.error(`${info.label}: preparing didn't start`, { description: e.message }),
  });
  const state = progress.data?.state ?? "idle";
  const latest = info.snapshots[0];
  const made = state === "done" ? (progress.data?.image ?? null) : null;
  // A new image shows once the settings (which list it) are read again.
  useEffect(() => {
    if (made && latest?.image !== made) {
      void queryClient.invalidateQueries({ queryKey: sandboxSettingsKey });
    }
  }, [made, latest?.image, queryClient]);
  const ready = status?.state === "available";
  const lines = progress.data?.lines.slice(-6) ?? [];
  // A build without the runner bundle can't make the image: said before anyone presses Prepare.
  const blocked = progress.data?.blocked ?? null;
  const servedBy = progress.data?.servedBy;
  return (
    <SettingRow
      label="Runner image"
      help={
        blocked ? (
          // The reason names the build serving the page.
          <span data-testid="sandbox-prepare-blocked">{blocked}</span>
        ) : (
          <>
            Made once for this build and region (the runner, its tools and the agent CLIs), then
            used by every new sandbox. Preparing bills a short run.
            {servedBy && (
              <span className="mt-1 block" data-testid="sandbox-served-by">
                {`Served by ${hardenServingBuildLabel(servedBy.build, servedBy.version)}; the image is made from its runner bundle.`}
              </span>
            )}
          </>
        )
      }
    >
      <div className="flex min-w-0 flex-col items-end gap-2" data-testid="sandbox-snapshot">
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground" data-testid="sandbox-snapshot-latest">
            {latest
              ? `${latest.version} · ${latest.region ?? "default region"}${gb(latest.sizeBytes)}`
              : "Not prepared yet"}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!ready || blocked !== null || state === "running" || prepare.isPending}
            onClick={() => prepare.mutate()}
            data-testid="sandbox-prepare"
          >
            {state === "running" ? "Preparing…" : latest ? "Prepare again" : "Prepare now"}
          </Button>
        </div>
        {(state === "running" || state === "failed") && (
          <div
            className="w-full max-w-md rounded-md border border-border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground"
            data-testid="sandbox-prepare-progress"
            aria-live="polite"
          >
            {lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their order is the key.
              <div key={i} className="truncate">
                {line}
              </div>
            ))}
            {state === "failed" && (
              <div className="text-destructive" data-testid="sandbox-prepare-error">
                {progress.data?.error}
              </div>
            )}
          </div>
        )}
      </div>
    </SettingRow>
  );
}
