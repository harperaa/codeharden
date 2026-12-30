import { type FactoryStatus, isBudgetPause } from "@codeden/contracts";
import type { ReactNode } from "react";
import { StatusDot } from "@/components/common/status-dot";
import { prsForYou } from "@/components/factory-view/view-stats";
import { clockTime, compact, usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ResetBudgetButton } from "./budget-reset";
import { DrainChip } from "./drain-chip";
import { LOOP_LABEL, stopProgress } from "./meta";
import { useStopStuck } from "./use-stop-stuck";
import { WipChip } from "./wip-chip";

/** One figure: what it counts, the number and what it is out of. */
function Figure({
  label,
  value,
  of,
  attention,
  children,
}: {
  label: string;
  value: ReactNode;
  of?: string;
  attention?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex items-baseline gap-1.5">
        <span
          className={cn(
            "text-lg leading-6 font-semibold tracking-tight tabular-nums",
            attention && "text-status-waiting",
          )}
        >
          {value}
        </span>
        {of && <span className="text-xs text-muted-foreground tabular-nums">{of}</span>}
        {children}
      </dd>
    </div>
  );
}

/** Today's spend against the budget, in dollars or tokens, with the bar that warns early. */
function Spend({ f }: { f: FactoryStatus }) {
  const { usd: maxUsd, tokens: maxTokens } = f.limits.dailyBudget;
  const spent = maxUsd ? f.spendToday.usd : f.spendToday.tokens;
  const max = maxUsd ?? maxTokens ?? 0;
  const show = maxUsd ? usd : compact;
  const percent = max > 0 ? Math.min(100, (spent / max) * 100) : 0;
  const paused = f.loopState === "paused" && isBudgetPause(f.pausedReason);
  return (
    <div className="min-w-0">
      <Figure label="Spent today" value={show(spent)} of={max > 0 ? `of ${show(max)}` : undefined}>
        {max > 0 && spent > 0 && !paused && <ResetBudgetButton projectId={f.projectId} link />}
      </Figure>
      {max > 0 && (
        <div className="mt-1 h-1 max-w-36 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div
            className={cn(
              "h-full rounded-full",
              percent > 85
                ? "bg-status-failed"
                : percent > 60
                  ? "bg-status-waiting"
                  : "bg-muted-foreground",
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      {f.budgetResetAt && (
        <p className="mt-1 text-xs text-muted-foreground">since {clockTime(f.budgetResetAt)}</p>
      )}
    </div>
  );
}

/** What the factory is doing right now, and the few numbers that say whether it is healthy. */
export function FactorySummary({ f, stopped }: { f: FactoryStatus; stopped: boolean }) {
  const loop = LOOP_LABEL[stopped ? "stopped" : f.loopState];
  const stopping = stopProgress(f, useStopStuck(f.projectId));
  const forYou = prsForYou(f);
  const { limits } = f;
  return (
    <div className="flex flex-wrap items-start gap-x-12 gap-y-5">
      <div className="min-w-44">
        <div
          className="flex items-center gap-2.5 text-lg leading-7 font-semibold tracking-tight"
          data-testid="factory-loop-state"
        >
          <StatusDot tone={loop.tone} />
          {stopping?.label ?? loop.label}
        </div>
        <div className="mt-1 flex flex-col items-start gap-1">
          {f.drain && !stopped && <DrainChip f={f} />}
          {stopping && (
            <span
              className={cn(
                "text-xs",
                stopping.isStuck ? "text-status-failed" : "text-muted-foreground",
              )}
            >
              …{stopping.detail}
              {stopping.isStuck && ". CodeDen keeps trying."}
            </span>
          )}
          <WipChip f={f} />
        </div>
      </div>
      <dl className="grid min-w-0 basis-full grid-cols-2 gap-x-8 gap-y-4 @[34rem]:grid-cols-3 @[56rem]:flex-1 @[56rem]:basis-0 @[56rem]:grid-cols-5">
        <Spend f={f} />
        <Figure
          label="Agents working"
          value={f.activeSessions}
          of={`of ${limits.maxConcurrentSessions}`}
        />
        <Figure label="Open pull requests" value={f.wip.openPrs} of={`limit ${f.wip.limit}`} />
        {limits.autoMerge ? (
          <Figure label="Merged today" value={f.mergesToday} of={`of ${limits.maxMergesPerDay}`} />
        ) : (
          <Figure label="Pull requests for you" value={forYou} attention={forYou > 0} />
        )}
        <Figure
          label="Failures in a row"
          value={f.consecutiveFailures}
          of={`pauses at ${limits.pauseAfterConsecutiveFailures}`}
          attention={f.consecutiveFailures > 0}
        />
      </dl>
    </div>
  );
}
