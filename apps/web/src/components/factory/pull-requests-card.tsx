import type { FactoryPrEntry } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { listRow } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { cn } from "@/lib/utils";
import { FactorySection } from "./factory-columns";
import { PR_STATE_LABEL } from "./meta";

/**
 * The factory's pull requests (§10.1, Merge): the merge queue in the order it merges, then the
 * other PRs the loop owns until they merge or close, then today's merges. Each says where it
 * stands: waiting for CI, queued, updating, rebasing, rebuilding, merged, waiting for you.
 */
export function PullRequestsCard({
  projectId,
  pullRequests,
}: {
  projectId: string;
  pullRequests: FactoryPrEntry[];
}) {
  const queued = pullRequests.filter((p) => p.queuePosition !== null).length;
  return (
    <FactorySection
      title="Pull requests"
      count={pullRequests.length}
      hint={
        queued > 0
          ? `${queued} in the merge queue, merged in this order. The rest are on their way to it, or wait for you.`
          : "Nothing is in the merge queue."
      }
      empty="No open factory pull requests."
      data-testid="factory-pull-requests"
    >
      <ol className="divide-y divide-border/70">
        {pullRequests.map((p) => (
          <PrRow key={`${p.itemId}:${p.pr.number}`} projectId={projectId} entry={p} />
        ))}
      </ol>
    </FactorySection>
  );
}

function PrRow({ projectId, entry }: { projectId: string; entry: FactoryPrEntry }) {
  const state = PR_STATE_LABEL[entry.state];
  return (
    <li data-testid="factory-pr" data-state={entry.state}>
      <Link
        to="/projects/$projectId/factory/$itemId"
        params={{ projectId, itemId: entry.itemId }}
        className={listRow}
      >
        <span
          className={cn(
            "inline-flex w-4 shrink-0 justify-center text-[13px] tabular-nums",
            entry.queuePosition !== null
              ? "font-semibold text-foreground"
              : "text-muted-foreground",
          )}
          title={
            entry.queuePosition !== null
              ? `Number ${entry.queuePosition} in the merge queue`
              : "Not in the merge queue"
          }
          data-testid="factory-pr-position"
        >
          {entry.queuePosition}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-muted-foreground tabular-nums">#{entry.pr.number}</span>
            <span className="truncate font-medium" title={entry.title}>
              {entry.title}
            </span>
          </span>
          {entry.note && (
            <span className="block truncate text-xs text-muted-foreground" title={entry.note}>
              {entry.note}
            </span>
          )}
        </span>
        <span
          className="inline-flex w-32 shrink-0 items-center gap-2 text-xs text-muted-foreground"
          title={state.help}
        >
          <StatusDot tone={state.tone} />
          {state.label}
        </span>
      </Link>
    </li>
  );
}
