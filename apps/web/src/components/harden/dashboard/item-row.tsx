import type { DashboardActionKind, DashboardItem, DashboardItemKind } from "@codeden/contracts";
import {
  Archive,
  ChevronRight,
  CircleCheck,
  CircleDollarSign,
  CirclePause,
  CircleX,
  Ellipsis,
  Factory,
  FileText,
  GitBranch,
  GitCompareArrows,
  GitPullRequest,
  Link2,
  ListFilter,
  Loader2,
  type LucideIcon,
  MessageCircleQuestion,
  OctagonAlert,
  PowerOff,
  ShieldAlert,
  ShieldQuestion,
  SquareTerminal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ScoreGauge } from "./gauge";
import { ItemDetails } from "./item-details";
import { ageLabel, KIND_LABELS, readingLabel, STATE_LABELS } from "./logic";

const ICONS: Record<DashboardItemKind, LucideIcon> = {
  pull_request: GitPullRequest,
  sync_pull_request: GitBranch,
  question: MessageCircleQuestion,
  approval: ShieldQuestion,
  failed_run: CircleX,
  factory_stopped: Factory,
  spec: FileText,
  setup_change: SquareTerminal,
  conflict: GitCompareArrows,
  triage: ListFilter,
  blocker: OctagonAlert,
  held_issue: CirclePause,
  security_hold: ShieldAlert,
  sandbox_must_stop: PowerOff,
  sandbox_kept: Archive,
  sandbox_spending: CircleDollarSign,
  public_link: Link2,
};

function Chip({ children, tone }: { children: React.ReactNode; tone?: "bad" | "good" | "warn" }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10.5px] whitespace-nowrap",
        tone === "bad" && "border-status-failed/40 text-status-failed",
        tone === "good" && "border-status-done/40 text-status-done",
        tone === "warn" && "border-status-waiting/50 text-foreground",
        !tone && "border-border text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** The state chips: checks, review, conflicts, and where it stands. */
function Chips({ item }: { item: DashboardItem }) {
  const pr = item.pr;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {pr && (
        <Chip
          tone={
            pr.checks.failed ? "bad" : pr.checks.pending || !pr.checks.total ? undefined : "good"
          }
        >
          {pr.checks.failed ? <CircleX className="size-3" /> : <CircleCheck className="size-3" />}
          {pr.checks.total ? `${pr.checks.passed}/${pr.checks.total}` : "no checks"}
        </Chip>
      )}
      {pr && pr.reviewDecision !== "none" && (
        <Chip
          tone={
            pr.reviewDecision === "approved"
              ? "good"
              : pr.reviewDecision === "changes_requested"
                ? "bad"
                : undefined
          }
        >
          {pr.reviewDecision === "approved"
            ? "Approved"
            : pr.reviewDecision === "changes_requested"
              ? "Changes requested"
              : "Review required"}
        </Chip>
      )}
      {pr?.mergeable === "conflicting" && <Chip tone="bad">Conflicts</Chip>}
      {pr && pr.protectedPaths.length > 0 && <Chip tone="warn">Protected path</Chip>}
      {/* The state, unless a chip above already says it. */}
      {!(item.state === "conflicts" && pr?.mergeable === "conflicting") &&
        !(item.state === "changes_requested" && pr?.reviewDecision === "changes_requested") && (
          <Chip
            tone={
              item.state === "failed" || item.state === "failing" || item.state === "conflicts"
                ? "bad"
                : item.needsYou
                  ? "warn"
                  : undefined
            }
          >
            {/* Until its files are read, where it stands isn't decided: not "Ready" yet. */}
            {item.filesReading ? "Reading…" : STATE_LABELS[item.state]}
          </Chip>
        )}
    </span>
  );
}

/**
 * One item on one line: icon and title, project (flat views), age, chips, both gauges, the
 * primary action and a menu with the others. The title unfolds the brief and the breakdowns.
 */
export function ItemRow({
  item,
  projectName,
  now,
  expanded,
  onToggle,
  onAction,
  onRefresh,
  busy,
}: {
  item: DashboardItem;
  projectName: string | null;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  onAction: (item: DashboardItem, action: DashboardActionKind) => void;
  onRefresh: (itemId: string) => void;
  busy: boolean;
}) {
  const Icon = ICONS[item.kind];
  const reading = item.filesReading ?? null;
  const primary = item.actions.find((a) => a.primary);
  const others = reading ? item.actions : item.actions.filter((a) => !a.primary);
  const detailsId = `dashboard-item-${item.id.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  return (
    <li
      className="border-b border-border/60 last:border-b-0"
      data-testid="dashboard-row"
      data-item={item.id}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:flex-nowrap">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={detailsId}
          // A phone gives the title the whole first line; the gauges and actions go under it.
          className="flex min-w-0 flex-[1_1_100%] items-start gap-2 rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:flex-1"
        >
          <ChevronRight
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-90",
            )}
          />
          <Icon
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-label={KIND_LABELS[item.kind]}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-[13px] font-medium">{item.title}</span>
              {item.pr && (
                <span className="shrink-0 text-xs text-muted-foreground">#{item.pr.number}</span>
              )}
            </span>
            <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {projectName && <span className="font-medium text-foreground/80">{projectName}</span>}
              <span title={`Opened ${new Date(item.createdAt).toLocaleString()}`}>
                {ageLabel(item.createdAt, now)}
              </span>
              {item.need && <span className="truncate">{item.need}</span>}
              <Chips item={item} />
              {item.pending && !reading && (
                <span className="text-2xs italic">brief on its way…</span>
              )}
            </span>
            {reading ? (
              <span
                className="mt-0.5 block text-xs text-muted-foreground"
                data-testid="row-reading"
              >
                {readingLabel(reading.lastReadAt, now)}
              </span>
            ) : (
              item.note && (
                <span className="mt-0.5 block text-xs text-muted-foreground" data-testid="row-note">
                  {item.note}
                </span>
              )
            )}
          </span>
        </button>
        {reading ? (
          // Scores made without its files would be shown as if they were final: not yet.
          <div
            className="hidden h-[62px] w-[132px] shrink-0 items-center justify-center rounded-md border border-dashed border-border text-center text-2xs text-muted-foreground/80 sm:flex"
            data-testid="scores-pending"
          >
            Scores once its files are read
          </div>
        ) : item.assessment.confidence || item.assessment.risk ? (
          <div className="flex items-center gap-1 pl-10 sm:pl-0">
            <ScoreGauge kind="confidence" value={item.assessment.confidence?.value ?? null} />
            <ScoreGauge kind="risk" value={item.assessment.risk?.value ?? null} />
          </div>
        ) : (
          // Not a merge decision: one quiet cell the gauges' size, so the columns line up.
          <div
            className="hidden h-[62px] w-[132px] shrink-0 items-center justify-center text-center text-2xs text-muted-foreground/80 sm:flex"
            data-testid="not-a-merge"
          >
            Not a merge decision
          </div>
        )}
        <div className="ml-auto flex w-[164px] shrink-0 items-center justify-end gap-1">
          {/* Its files are being read: what it offers isn't decided yet, so no button that
              might change under the pointer; Open stays in the menu. */}
          {reading ? (
            <span
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
              data-testid="reading-files"
            >
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              Reading files…
            </span>
          ) : null}
          {primary && !reading && (
            <Button
              size="sm"
              variant={primary.kind === "open" || primary.kind === "answer" ? "outline" : "default"}
              disabled={busy}
              onClick={() => onAction(item, primary.kind)}
            >
              {primary.label}
            </Button>
          )}
          {others.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`More actions for ${item.title}`}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {others.map((a) => (
                  <DropdownMenuItem
                    key={a.kind}
                    disabled={busy}
                    onSelect={() => onAction(item, a.kind)}
                  >
                    {a.label}
                    {a.confirm ? "…" : ""}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {expanded && (
        <div id={detailsId}>
          <ItemDetails item={item} now={now} onRefresh={onRefresh} />
        </div>
      )}
    </li>
  );
}
