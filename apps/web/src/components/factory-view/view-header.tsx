import { type FactoryStatus, isBudgetPause, type Project } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Ellipsis,
  Factory,
  Maximize,
  Minimize,
  Play,
  UserRound,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { StatusDot } from "@/components/common/status-dot";
import { AppPreviewButton } from "@/components/factory/app-preview";
import { ExperimentalBadge } from "@/components/factory/autonomy-dialog";
import { ResetBudgetButton } from "@/components/factory/budget-reset";
import { DrainChip } from "@/components/factory/drain-chip";
import { FactoryRunButtons } from "@/components/factory/factory-actions";
import { FactoryGuideButton } from "@/components/factory/factory-guide";
import { FactoryMenu } from "@/components/factory/factory-menu";
import { KillSwitchButton } from "@/components/factory/kill-switch";
import { LOOP_LABEL, MODE_LABEL, stopProgress } from "@/components/factory/meta";
import { useStopStuck } from "@/components/factory/use-stop-stuck";
import { WipChip } from "@/components/factory/wip-chip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { cn } from "@/lib/utils";
import type { ViewMode } from "./view-mode";
import { ViewModeToggle } from "./view-mode-toggle";

/** Browser full screen for the view (in the desktop app too; F11 there does the same). */
function useFullscreen() {
  const supported = typeof document !== "undefined" && document.fullscreenEnabled === true;
  const [on, setOn] = useState(() => Boolean(document.fullscreenElement));
  useEffect(() => {
    const update = () => setOn(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  const toggle = () => {
    const done = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    void done?.catch(() => toast.error("Full screen isn't available here"));
  };
  return { supported, on, toggle };
}

function LoopChip({ f }: { f: FactoryStatus }) {
  const stopped = f.killSwitch || f.globalKillSwitch || f.loopState === "stopped";
  const loop = LOOP_LABEL[stopped ? "stopped" : f.loopState];
  const stopping = stopProgress(f, useStopStuck(f.projectId));
  const why = stopping
    ? stopping.detail
    : f.globalKillSwitch
      ? "global kill switch"
      : f.killSwitch
        ? "kill switch"
        : f.loopState === "paused"
          ? f.pausedReason
          : null;
  if (f.drain && !stopped) return <DrainChip f={f} />;
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-2 text-[13px] font-medium",
        loop.tone === "failed" && "text-status-failed",
        loop.tone === "waiting" && "text-status-waiting",
      )}
      data-testid="factory-view-loop"
      title={why ?? undefined}
    >
      <StatusDot tone={loop.tone} />
      <span className="shrink-0">{stopping?.label ?? loop.label}</span>
      {why && <span className="truncate font-normal">{why}</span>}
    </span>
  );
}

function Count({
  n,
  label,
  tone,
  icon,
}: {
  n: number;
  label: string;
  tone: "waiting" | "failed";
  icon: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs tabular-nums",
        n === 0 && "border-border text-muted-foreground",
        n > 0 &&
          tone === "waiting" &&
          "border-status-waiting/40 bg-status-waiting/10 text-status-waiting",
        n > 0 &&
          tone === "failed" &&
          "border-status-failed/40 bg-status-failed/10 text-status-failed",
      )}
      data-testid={`factory-view-count-${tone}`}
    >
      {icon}
      <span className="font-semibold">{n}</span> {label}
    </span>
  );
}

/** The Factory view's header: the project, mode and loop, what waits on you, and the controls. */
export function ViewHeader({
  project,
  f,
  needsPerson,
  failed,
  view,
  storeys,
  boardAction,
}: {
  project: Project;
  f: FactoryStatus;
  needsPerson: number;
  failed: number;
  view: ViewMode;
  /** Floor controls use the compact header. Storey tabs render only for dark factories. */
  storeys?: ReactNode;
  boardAction?: ReactNode;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const full = useFullscreen();
  const stopped = f.killSwitch || f.globalKillSwitch || f.loopState === "stopped";
  const stopping = stopProgress(f, useStopStuck(f.projectId));
  const resume = useMutation({
    mutationFn: () => client.factory.resume(f.projectId),
    onSuccess: () => {
      toast.success("Loop resumed");
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e) => toast.error("Couldn't resume", { description: e.message }),
  });
  const floor = storeys !== undefined;
  const counts = (
    <div className="flex items-center gap-1.5">
      <Count
        n={needsPerson}
        label="need you"
        tone="waiting"
        icon={<UserRound className="size-3" aria-hidden />}
      />
      <Count
        n={failed}
        label="failed"
        tone="failed"
        icon={<AlertTriangle className="size-3" aria-hidden />}
      />
    </div>
  );
  const resumeControls = (
    <>
      {" "}
      {f.loopState === "paused" && !stopped && !f.drain && (
        <Button size="sm" onClick={() => resume.mutate()} disabled={resume.isPending}>
          <Play /> Resume
        </Button>
      )}
      {f.loopState === "paused" && !stopped && isBudgetPause(f.pausedReason) && (
        <ResetBudgetButton projectId={f.projectId} size="sm" />
      )}
    </>
  );
  const killSwitch = (
    <KillSwitchButton
      compact={floor}
      scope={{ projectId: f.projectId }}
      on={f.killSwitch}
      drain={f.drain}
      paused={f.loopState === "paused"}
    />
  );
  const exitView = (
    <Button size="icon-sm" variant="ghost" asChild>
      <Link
        to="/projects/$projectId"
        params={{ projectId: f.projectId }}
        // Leaving the view leaves full screen too.
        onClick={() => full.on && void document.exitFullscreen().catch(() => {})}
        aria-label="Exit the factory view"
        title="Exit the factory view"
        data-testid="factory-view-exit"
      >
        <X />
      </Link>
    </Button>
  );
  const fullScreen = full.supported && (
    <Button
      size={floor ? "sm" : "icon-sm"}
      variant="ghost"
      onClick={full.toggle}
      title={full.on ? "Exit full screen" : "Full screen"}
      // The accessible name stays even on small screens.
      aria-label={full.on ? "Exit full screen" : "Full screen"}
      data-testid="factory-view-fullscreen"
    >
      {full.on ? <Minimize /> : <Maximize />}
      {floor && (full.on ? "Exit full screen" : "Full screen")}
    </Button>
  );
  if (floor) {
    const warning = stopped || f.loopState === "paused" || !!f.drain;
    return (
      <header
        data-testid="factory-view-header"
        className="flex min-h-12 shrink-0 items-center gap-2 border-b px-2 py-1.5 sm:gap-3 sm:px-4"
      >
        <Factory className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
        <div className="min-w-0" title={project.name}>
          <h1 className="truncate text-sm font-semibold">{project.name}</h1>
          <div
            className={cn(
              "truncate text-[11px]",
              warning ? "text-status-waiting" : "text-muted-foreground",
            )}
          >
            {stopped
              ? stopping
                ? `${stopping.label}, ${stopping.detail}`
                : "Stopped"
              : f.drain
                ? "Finishing work"
                : LOOP_LABEL[f.loopState].label}
          </div>
        </div>
        {(needsPerson > 0 || failed > 0) && (
          <button
            type="button"
            title="Open the board to review work that needs you"
            onClick={() => view.set("board")}
            className="hidden shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted sm:flex"
          >
            {needsPerson > 0 && <span className="text-status-waiting">{needsPerson} need you</span>}
            {failed > 0 && <span className="text-status-failed">{failed} failed</span>}
          </button>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <AppPreviewButton projectId={project.id} compact />
          {view.available && <ViewModeToggle view={view} />}
          {killSwitch}
          <Popover>
            <PopoverTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Factory controls"
                title="Factory controls"
              >
                <Ellipsis />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              aria-label="Factory controls"
              tabIndex={-1}
              onOpenAutoFocus={(event) => {
                if (event.target instanceof HTMLElement) {
                  event.preventDefault();
                  event.target.focus();
                }
              }}
              className="max-h-[80dvh] w-auto max-w-[calc(100vw-1rem)] gap-3 overflow-auto p-3"
            >
              <div className="flex items-center gap-2 text-xs font-medium">
                {MODE_LABEL[f.mode]} {f.experimental && <ExperimentalBadge />}
                <span className="ml-auto">
                  <FactoryGuideButton />
                </span>
              </div>
              {storeys}
              <div className="flex flex-col items-start gap-2 border-y py-3">
                <LoopChip f={f} />
                <WipChip f={f} />
                {counts}
                {resumeControls}
              </div>
              <div className="flex items-center gap-1">
                <FactoryRunButtons f={f} stopped={stopped} />
                <div className="ml-auto">{fullScreen}</div>
              </div>
            </PopoverContent>
          </Popover>
          {exitView}
        </div>
      </header>
    );
  }
  return (
    <header
      className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border px-4 py-1.5"
      data-testid="factory-view-header"
    >
      <div className="min-w-0">
        <h1 className="truncate text-[15px] leading-5 font-semibold tracking-tight">
          {project.name}
        </h1>
        <p className="truncate text-xs text-muted-foreground">{MODE_LABEL[f.mode]}</p>
      </div>
      <LoopChip f={f} />
      <WipChip f={f} />
      <div className="ml-auto flex flex-wrap items-center gap-1">
        {resumeControls}
        {view.available && <ViewModeToggle view={view} />}
        <AppPreviewButton projectId={project.id} />
        {killSwitch}
        {boardAction}
        <FactoryMenu f={f} stopped={stopped} />
        {fullScreen}
        {exitView}
      </div>
    </header>
  );
}
