import {
  type FactoryMergeChecks,
  type FactoryWorkItem,
  type MergeCheck,
  stoppedRetry,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Check, Clock, GitMerge, Minus, Undo2, UserCheck, X } from "lucide-react";
import { Children, type ReactNode } from "react";
import { toast } from "sonner";
import { rowList, SectionHeading } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CHECK_HELP, CHECK_LABEL, STAGE_LABEL } from "./meta";
import { RetryButton } from "./retry-button";

/** A headed list; `empty` says what will show up there. */
export function FactorySection({
  title,
  count,
  attention,
  empty,
  hint,
  children,
  ...props
}: {
  title: string;
  count: number;
  attention?: boolean;
  empty: string;
  /** What the list is, under its title. */
  hint?: ReactNode;
  children: ReactNode;
  id?: string;
  "data-testid"?: string;
}) {
  return (
    <section className="min-w-0 scroll-mt-4" aria-label={title} {...props}>
      <SectionHeading count={count} attention={attention}>
        {title}
      </SectionHeading>
      {hint && <p className="-mt-1 mb-2 max-w-prose text-xs text-muted-foreground">{hint}</p>}
      <div className={rowList}>
        {count === 0 ? (
          <p className="py-3 text-[13px] text-muted-foreground">{empty}</p>
        ) : (
          // A cell per row, so the hairlines stay straight under the rows' round highlight.
          Children.map(children, (child) => <div>{child}</div>)
        )}
      </div>
    </section>
  );
}

const rowCls =
  "-mx-2 flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] transition-colors hover:bg-accent/50";

function ItemLink({
  projectId,
  item,
  children,
}: {
  projectId: string;
  item: { id: string };
  children: ReactNode;
}) {
  return (
    <Link
      to="/projects/$projectId/factory/$itemId"
      params={{ projectId, itemId: item.id }}
      className={rowCls}
      data-testid="factory-item-link"
    >
      {children}
    </Link>
  );
}

/**
 * Issues the factory ignored because their author isn't trusted (§10.1). Nothing runs on them
 * until you let one in; what you let in is never merged automatically.
 */
export function IgnoredColumn({
  projectId,
  ignored,
}: {
  projectId: string;
  ignored: FactoryWorkItem[];
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const admit = useMutation({
    mutationFn: (itemId: string) => client.factory.admit(projectId, { itemId }),
    onSuccess: (item) => {
      toast.success("Let in", {
        description: `${item.title} runs through its pipeline; you merge the result.`,
      });
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e: Error) => toast.error("Couldn't let it in", { description: e.message }),
  });
  return (
    <FactorySection
      title="Ignored issues"
      count={ignored.length}
      hint="Opened by someone who isn't a trusted author. Nothing runs on them until you let one in."
      empty="No ignored issues."
    >
      {ignored.map((w) => (
        <div key={w.id} className={cn(rowCls, "pr-1")} data-testid="ignored-issue">
          <Link
            to="/projects/$projectId/factory/$itemId"
            params={{ projectId, itemId: w.id }}
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            {w.issue && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                #{w.issue.number}
              </span>
            )}
            <span className="truncate text-muted-foreground" title={w.title}>
              {w.title}
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              @{w.author ?? "unknown"}
            </span>
          </Link>
          <Button
            size="xs"
            variant="ghost"
            className="shrink-0"
            title="Let the factory take this on. A person merges the result."
            disabled={admit.isPending}
            onClick={() => admit.mutate(w.id)}
          >
            <UserCheck /> Let in
          </Button>
        </div>
      ))}
    </FactorySection>
  );
}

const checkStyle = {
  pass: { icon: Check, cls: "text-muted-foreground [&_svg]:text-status-done" },
  fail: { icon: X, cls: "bg-status-failed/12 text-status-failed" },
  pending: { icon: Clock, cls: "text-muted-foreground" },
  skipped: { icon: Minus, cls: "text-muted-foreground" },
};

/** One merge-check result as a small pill (detail in the tooltip). */
export function CheckPill({ check }: { check: MergeCheck }) {
  const s = checkStyle[check.state];
  return (
    <span
      title={check.detail ?? CHECK_HELP[check.name]}
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-xs",
        s.cls,
        check.escalate && "bg-status-waiting/12 text-status-waiting",
      )}
      data-check={check.name}
      data-state={check.state}
    >
      {check.escalate ? <AlertTriangle className="size-3" /> : <s.icon className="size-3" />}
      {CHECK_LABEL[check.name]}
    </span>
  );
}

export function ChecksColumn({
  projectId,
  checks,
}: {
  projectId: string;
  checks: FactoryMergeChecks[];
}) {
  return (
    <FactorySection
      title="Merge checks"
      count={checks.length}
      empty="Pull requests show their checks here before they merge."
    >
      {checks.map((pr) => (
        <Link
          key={pr.itemId}
          to="/projects/$projectId/factory/$itemId"
          params={{ projectId, itemId: pr.itemId }}
          className="-mx-2 block rounded-lg px-2 py-2.5 transition-colors hover:bg-accent/50"
        >
          <div className="mb-1.5 flex items-center gap-2 text-[13px]">
            <span className="text-xs text-muted-foreground tabular-nums">#{pr.prNumber}</span>
            <span className="truncate">{pr.title}</span>
          </div>
          <div className="-ml-1.5 flex flex-wrap gap-x-1 gap-y-0.5">
            {pr.checks.map((c) => (
              <CheckPill key={c.name} check={c} />
            ))}
          </div>
          {pr.reviewerProvider && (
            <p className="mt-1 text-xs text-muted-foreground">
              Reviewer: {pr.reviewerProvider}
              {pr.verdict && `, ${pr.verdict.replace("_", " ")}`}
              {pr.reviewerNote && ` · ${pr.reviewerNote}`}
            </p>
          )}
        </Link>
      ))}
    </FactorySection>
  );
}

const recentIcon = {
  merged: { icon: GitMerge, cls: "text-chart-4" },
  reverted: { icon: Undo2, cls: "text-status-failed" },
  failed: { icon: X, cls: "text-status-failed" },
  rejected: { icon: X, cls: "text-muted-foreground" },
  escalated: { icon: AlertTriangle, cls: "text-status-waiting" },
};

export function RecentColumn({
  projectId,
  recent,
}: {
  projectId: string;
  recent: FactoryWorkItem[];
}) {
  return (
    <FactorySection
      title="Recent results"
      count={recent.length}
      empty="What the factory merges, reverts or stops shows up here."
    >
      {recent.map((w) => {
        const s = recentIcon[w.stage as keyof typeof recentIcon] ?? recentIcon.merged;
        const row = (
          <>
            <s.icon className={cn("size-3.5 shrink-0", s.cls)} />
            <span
              className={cn("truncate", w.stage === "rejected" && "text-muted-foreground")}
              title={[w.reason, w.note].filter(Boolean).join(" · ") || undefined}
            >
              {w.title}
            </span>
            <span className={cn("ml-auto shrink-0 text-xs", s.cls)}>
              {STAGE_LABEL[w.stage].label}, {ago(w.updatedAt)}
            </span>
          </>
        );
        if (!stoppedRetry(w)) {
          return (
            <ItemLink key={w.id} projectId={projectId} item={w}>
              {row}
            </ItemLink>
          );
        }
        // Stopped work: Retry right here (its open PR back to review, or a fresh attempt).
        return (
          <div key={w.id} className={cn(rowCls, "pr-1")} data-testid="factory-stopped-item">
            <Link
              to="/projects/$projectId/factory/$itemId"
              params={{ projectId, itemId: w.id }}
              className="flex min-w-0 flex-1 items-center gap-2"
              data-testid="factory-item-link"
            >
              {row}
            </Link>
            <RetryButton projectId={projectId} item={w} />
          </div>
        );
      })}
    </FactorySection>
  );
}
