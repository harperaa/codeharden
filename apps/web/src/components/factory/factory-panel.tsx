import { type FactoryStatus, isBudgetPause, type Project } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Play } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Segmented } from "@/components/common/segmented";
import { AppPreviewButton } from "@/components/factory/app-preview";
import { NewIssueButton } from "@/components/github/local-work";
import { MovingToGithub } from "@/components/github/moving";
import { SectionBar } from "@/components/project/project-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { factoryKeys, useFactoryStatus } from "@/lib/factory";
import { ago, compact } from "@/lib/format";
import { AutonomyDialog } from "./autonomy-dialog";
import { ResetBudgetButton } from "./budget-reset";
import { OpenFactoryViewButton } from "./factory-actions";
import { ChecksColumn, IgnoredColumn, RecentColumn } from "./factory-columns";
import { FactoryMenu } from "./factory-menu";
import { FactorySummary } from "./factory-summary";
import { KillSwitchButton } from "./kill-switch";
import { LessonsCard } from "./lessons-card";
import { PipelineDiagram } from "./pipeline-diagram";
import { PullRequestsCard } from "./pull-requests-card";
import { ScorecardCard } from "./scorecard-card";
import { SPOT_CHECKS_ANCHOR } from "./spot-checks";
import { SpotChecksCard } from "./spot-checks-card";
import { StepTimesCard } from "./step-times-card";

/** The panel's views; Now is the default and stays out of the address. */
export type FactoryPanelView = "now" | "prs" | "results";

/** Why the factory isn't running, or needs you, with the way out where there is one. */
function Notices({ f }: { f: FactoryStatus }) {
  const budgetPaused = f.loopState === "paused" && isBudgetPause(f.pausedReason);
  const blocked = f.globalKillSwitch
    ? "The global kill switch is on: no project's factory runs."
    : !f.visionExists
      ? "The vision file is missing. The factory won't start work without it: add it under Instructions."
      : f.pausedReason
        ? `Paused: ${f.pausedReason}`
        : null;
  if (!blocked && !f.stallReason) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-lg bg-status-waiting/10 px-3.5 py-2.5 text-[13px]"
    >
      <AlertTriangle className="size-4 shrink-0 text-status-waiting" />
      <div className="min-w-0 flex-1 space-y-0.5">
        {f.stallReason && <p>{f.stallReason}</p>}
        {blocked && <p>{blocked}</p>}
      </div>
      {f.globalKillSwitch && <KillSwitchButton scope="global" on size="xs" />}
      {!f.globalKillSwitch && f.visionExists && budgetPaused && (
        <ResetBudgetButton projectId={f.projectId} />
      )}
    </div>
  );
}

/** The rules the factory runs under, in a line, and when it last looked. */
function Rules({ f }: { f: FactoryStatus }) {
  const trusted = [f.githubLogin, ...f.limits.trustedAuthors].filter(Boolean).map((l) => `@${l}`);
  const isLocal = f.tracker === "local";
  const facts = [
    isLocal
      ? ["Work kept", "on this computer"]
      : ["Trusted authors", trusted.join(", ") || "the GitHub account"],
    ["Auto-merge", f.limits.autoMerge ? "on" : "off"],
    ["Protected areas", f.limits.protectedPaths.join(", ") || "from the vision"],
    ["Deploys", f.limits.allowDeploys ? "allowed" : "off"],
    isLocal
      ? ["Checks", f.localChecks.join(", ") || "none"]
      : ["CI", f.tuning.requireCi ? "required" : "optional"],
    [
      "Largest change",
      f.tuning.maxChangedLines !== null
        ? `${f.tuning.maxChangedLines.toLocaleString()} lines`
        : "no limit",
    ],
    ["Tokens today", compact(f.spendToday.tokens)],
    ...(f.lastTickAt ? [["Last check", ago(f.lastTickAt)]] : []),
  ];
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
      {facts.map(([label, value]) => (
        <div key={label} className="flex min-w-0 gap-1.5">
          <dt>{label}</dt>
          <dd className="truncate text-foreground/85">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Digest({ f }: { f: FactoryStatus }) {
  if (!f.lastDigest) return null;
  const { day, shipped, rejected, waiting, text } = f.lastDigest;
  return (
    <details className="border-b border-border/70 text-xs">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-[13.5px] font-medium hover:bg-accent/50">
        Digest for {day}
        <span className="text-xs font-normal text-muted-foreground">
          {shipped.length} shipped, {rejected.length} rejected, {waiting.length} waiting on you
        </span>
      </summary>
      <pre className="px-2 pb-4 font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-foreground/85">
        {text}
      </pre>
    </details>
  );
}

/**
 * A project's software or dark factory (§10.1): what it is doing now (its state, its figures and
 * the live pipelines), its pull requests, and what came of the work.
 */
export function FactoryPanel({
  project,
  view: asked,
}: {
  project: Project;
  view?: FactoryPanelView;
}) {
  const projectId = project.id;
  const client = useClient();
  const queryClient = useQueryClient();
  const { data: f } = useFactoryStatus(projectId);
  // `#spot-checks`: opened from the inbox's spot-check item.
  const focusChecks = useLocation({ select: (l) => l.hash }) === SPOT_CHECKS_ANCHOR;
  const view = asked ?? (focusChecks ? "results" : "now");
  const navigate = useNavigate();
  // In the address, so going back from an item returns to the view it was opened from.
  const setView = (next: FactoryPanelView) =>
    void navigate({
      to: "/projects/$projectId",
      params: { projectId },
      search: { view: next },
      replace: true,
    });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const resume = useMutation({
    mutationFn: () => client.factory.resume(projectId),
    onSuccess: () => {
      toast.success("Factory resumed");
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e: Error) => toast.error("Couldn't resume", { description: e.message }),
  });

  if (!f) {
    return (
      <div className="space-y-6 px-6 py-6">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }
  const stopped = f.killSwitch || f.globalKillSwitch || f.loopState === "stopped";
  const paused = f.loopState === "paused";
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="factory-panel">
      <SectionBar
        actions={
          <>
            {f.tracker === "local" && <NewIssueButton projectId={projectId} />}
            <AppPreviewButton projectId={projectId} />
            <OpenFactoryViewButton projectId={projectId} />
            {paused && !f.drain && (
              <Button size="sm" onClick={() => resume.mutate()} disabled={resume.isPending}>
                <Play /> Resume
              </Button>
            )}
            <KillSwitchButton
              scope={{ projectId }}
              on={f.killSwitch}
              drain={f.drain}
              paused={paused}
            />
            <FactoryMenu f={f} stopped={stopped} onSettings={() => setSettingsOpen(true)} />
          </>
        }
      >
        <Segmented
          label="Factory view"
          value={view}
          onChange={setView}
          segments={[
            { id: "now", label: "Now" },
            { id: "prs", label: "Pull requests", count: f.pullRequests.length },
            {
              id: "results",
              label: "Results",
              ...(f.spotChecks.outstanding > 0
                ? { count: f.spotChecks.outstanding, attention: true }
                : {}),
            },
          ]}
        />
      </SectionBar>
      <div key={view} className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="@container w-full max-w-[100rem] space-y-9 px-4 pt-3 pb-10 sm:px-6">
          {view === "now" ? (
            <>
              {f.moving && <MovingToGithub move={f.moving} />}
              <Notices f={f} />
              <FactorySummary f={f} stopped={stopped} />
              <PipelineDiagram f={f} />
              <Rules f={f} />
            </>
          ) : view === "prs" ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-10 @[64rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <PullRequestsCard projectId={projectId} pullRequests={f.pullRequests} />
              <ChecksColumn projectId={projectId} checks={f.mergeChecks} />
            </div>
          ) : (
            <>
              <div>
                <SpotChecksCard
                  projectId={projectId}
                  spotChecks={f.spotChecks}
                  focus={focusChecks}
                />
                <LessonsCard
                  projectId={projectId}
                  lessons={f.lessons}
                  learning={f.tuning.learnFromReviews}
                />
                <ScorecardCard projectId={projectId} />
                <StepTimesCard projectId={projectId} />
                <Digest f={f} />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-10 @[64rem]:grid-cols-2">
                <RecentColumn projectId={projectId} recent={f.recent} />
                <IgnoredColumn projectId={projectId} ignored={f.ignored} />
              </div>
            </>
          )}
        </div>
      </div>
      <AutonomyDialog project={project} open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}
