import {
  HARDEN_PRODUCT_NAME,
  type ProdPreviewPlan,
  type ProdPreviewState,
  type ProdPreviewStatus,
} from "@codeden/contracts";
import { ExternalLink, ListChecks } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { InfoHint } from "@/components/common/info-hint";
import { StatusDot } from "@/components/common/status-dot";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useClient } from "@/lib/api";
import type { Tone } from "@/lib/format";
import { ProdPreviewConfirmDialog } from "./confirm-dialog";
import { ProdPreviewDetailsDialog, ProdPreviewStopDialog, stepDuration } from "./dialogs";
import { useProdPreview } from "./use-prod-preview";

const LABEL: Record<ProdPreviewStatus, string> = {
  off: "Off",
  building: "Building",
  starting: "Starting",
  running: "Running",
  stopping: "Stopping",
  stopped: "Stopped",
  failed: "Failed",
};
const TONE: Record<ProdPreviewStatus, Tone> = {
  off: "idle",
  building: "running",
  starting: "running",
  running: "done",
  stopping: "running",
  stopped: "idle",
  failed: "failed",
};

/** What Prod preview is, on the help icon after its label. */
export const PROD_PREVIEW_ABOUT = `Builds this session's branch of ${HARDEN_PRODUCT_NAME} as the real package and runs it beside the app you use, with its own home folder and port, so you can try the change as it would ship. It runs as you, like any program you start.`;

/** How the home was filled, as the strip says it. */
export function homeLabel(state: ProdPreviewState): string | null {
  if (state.homeMode === "copy")
    return state.credentials ? "copy with your credentials" : "copy of your setup";
  if (state.homeMode === "kept") return "kept home";
  if (state.homeMode === "empty") return "empty home";
  return null;
}

/** The step running now, with how long it has run. */
function currentStep(state: ProdPreviewState): string | null {
  const step = state.steps.find((s) => s.status === "running");
  if (!step) return null;
  const name = step.name === "home" ? "Home" : step.name[0]?.toUpperCase() + step.name.slice(1);
  const took = stepDuration(step, Date.now());
  return took ? `${name} · ${took}` : name;
}

/** Where the strip puts a session's Prod preview: in its row, and under it. */
export interface ProdPreviewParts {
  /** The switch, the status, Open and the facts: items of the strip's own flex row. */
  inline: ReactNode;
  /** The failed run's output and the dialogs, under the row. */
  below: ReactNode;
}

/**
 * A session's Prod preview on its strip, on Dev preview's line (`docs/codeharden-prod-preview.md`):
 * the switch, the status with the step under way, and when it runs, Open, the version, the port
 * and the home. Switching on asks first (`confirm-dialog.tsx`); switching off asks whether to
 * delete its home. It hands its parts to `children`, which places them; both are null where it
 * isn't offered (any project but this app's own repository).
 */
export function ProdPreviewControl({
  sessionId,
  children,
}: {
  sessionId: string;
  children: (parts: ProdPreviewParts | null) => ReactNode;
}) {
  const client = useClient();
  const { state, start, stop, open } = useProdPreview(sessionId);
  const [plan, setPlan] = useState<ProdPreviewPlan | null>(null);
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [details, setDetails] = useState(false);
  if (!state?.offered) return children(null);
  const on = state.status !== "off";
  const blocked = on ? null : state.unavailable;
  const ask = async () => {
    setAsking(true);
    try {
      const next = await client.prodPreview.plan(sessionId);
      if (next.refusal) toast.error("Prod preview can't start", { description: next.refusal });
      else setPlan(next);
    } catch (error) {
      toast.error("Prod preview can't start", { description: (error as Error).message });
    } finally {
      setAsking(false);
    }
  };
  /** A person confirms the project's new repository, in the dialog on their screen; then look again. */
  const confirmRepository = async (projectId: string) => {
    try {
      await client.prodPreview.confirmRepository(projectId);
      setPlan(await client.prodPreview.plan(sessionId));
    } catch (error) {
      toast.error("Not confirmed", { description: (error as Error).message });
    }
  };
  const ended = state.status === "failed" || state.status === "stopped";
  const step = currentStep(state);
  const home = homeLabel(state);
  // `contents`: the items lay out as the strip row's own, so they wrap with Dev preview's.
  const inline = (
    <span className="contents" data-testid="prod-preview-control">
      <span aria-hidden className="h-3.5 w-px shrink-0 bg-border" />
      <span className="inline-flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center gap-2" tabIndex={blocked ? 0 : undefined}>
              <Switch
                size="sm"
                aria-label="Prod preview"
                data-testid="prod-preview-switch"
                checked={on}
                disabled={
                  asking ||
                  start.isPending ||
                  stop.isPending ||
                  state.status === "stopping" ||
                  (blocked !== null && !on)
                }
                onCheckedChange={(next) => (next ? void ask() : setStopping(true))}
              />
              <span className="font-medium text-foreground/80">Prod preview</span>
            </span>
          </TooltipTrigger>
          {blocked && (
            <TooltipContent className="max-w-72 text-left leading-snug">{blocked}</TooltipContent>
          )}
        </Tooltip>
        <InfoHint label="Prod preview" ariaLabel="What is Prod preview?">
          {PROD_PREVIEW_ABOUT}
        </InfoHint>
      </span>
      {on && (
        <span
          className="inline-flex items-center gap-1.5 text-muted-foreground"
          data-testid="prod-preview-status"
          data-status={state.status}
        >
          <StatusDot tone={TONE[state.status]} />
          {LABEL[state.status]}
          {step && <span data-testid="prod-preview-step">({step})</span>}
        </span>
      )}
      {state.status === "running" && (
        <Button
          size="xs"
          variant="ghost"
          disabled={state.remote || open.isPending}
          title={state.remote ? "It opens on the computer running the app." : undefined}
          onClick={() => open.mutate()}
          data-testid="prod-preview-open"
        >
          <ExternalLink />
          Open
        </Button>
      )}
      {state.status === "running" && (
        <span className="text-muted-foreground" data-testid="prod-preview-facts">
          {[
            state.version,
            state.head ? `commit ${state.head.slice(0, 12)}` : null,
            state.port ? `port ${state.port}` : null,
            home,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
      {state.message && (
        <span
          className={
            ended && state.status === "failed"
              ? "min-w-0 truncate text-status-failed"
              : "min-w-0 truncate text-muted-foreground"
          }
          title={state.message}
          data-testid="prod-preview-message"
        >
          {state.message}
        </span>
      )}
      {blocked && !on && (
        <span className="min-w-0 truncate text-muted-foreground" data-testid="prod-preview-blocked">
          {blocked}
        </span>
      )}
      {!on && !blocked && state.keptHome && (
        <span className="text-muted-foreground" data-testid="prod-preview-kept">
          Home kept from the last run
        </span>
      )}
      {on && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setDetails(true)}
          data-testid="prod-preview-details-open"
        >
          <ListChecks />
          Details
        </Button>
      )}
    </span>
  );
  const below = (
    <>
      {ended && state.logTail.length > 0 && (
        <pre
          data-testid="prod-preview-tail"
          className="mx-4 mb-2 max-h-28 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap wrap-anywhere text-muted-foreground scroll-thin"
        >
          {state.logTail.join("\n")}
        </pre>
      )}
      <ProdPreviewConfirmDialog
        plan={plan}
        starting={start.isPending}
        onCancel={() => setPlan(null)}
        onStart={(req) => start.mutate(req, { onSuccess: () => setPlan(null) })}
        onConfirmRepository={(projectId) => void confirmRepository(projectId)}
      />
      {/* Mounted only while asked, so each stop starts with "Delete its home" ticked. */}
      {stopping && (
        <ProdPreviewStopDialog
          state={state}
          open
          stopping={stop.isPending}
          onCancel={() => setStopping(false)}
          onStop={(deleteHome) => stop.mutate(deleteHome, { onSettled: () => setStopping(false) })}
        />
      )}
      {details && (
        <ProdPreviewDetailsDialog state={state} open={details} onClose={() => setDetails(false)} />
      )}
    </>
  );
  return children({ inline, below });
}
