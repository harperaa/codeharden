import type { FactoryWorkItem, WorkType } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Bug, FileText, Layers3, RotateCcw, ShieldAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { InfoHint } from "@/components/common/info-hint";
import { StatusDot } from "@/components/common/status-dot";
import type { Tone } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LANE_HELP, REVISE_HELP, type StepOff, TYPE_LABEL } from "./meta";

/**
 * The pieces of the pipeline diagram (§10.1), drawn like a commit graph: every lane is one rail,
 * its steps are stations on it, and the work sits under the station it is at.
 *
 * The diagram is a size container. Under 56rem the rails run down the left edge, one lane after
 * another; from 56rem they run left to right and branch off, and back into, the first lane's.
 * The rails themselves are drawn in `pipeline.css` (`.rail-*`).
 */

/** Items listed at a station before "N more". */
const MAX_LINES = 3;

const laneIcons = { bug: Bug, feature: Layers3, docs: FileText };

/** One piece of work: its state, its number and its title. Opens the agent working on it. */
export function WorkLine({
  w,
  projectId,
  tone,
  queued,
}: {
  w: FactoryWorkItem;
  projectId: string;
  tone: Tone;
  /** Waiting at the first step for a free agent. */
  queued?: boolean;
}) {
  const navigate = useNavigate();
  const number = w.issue ? `#${w.issue.number}` : w.pr ? `#${w.pr.number}` : null;
  const sessionId = queued ? null : w.activeSessionId;
  const open = () =>
    sessionId
      ? void navigate({ to: "/sessions/$sessionId", params: { sessionId } })
      : void navigate({
          to: "/projects/$projectId/factory/$itemId",
          params: { projectId, itemId: w.id },
        });
  const hint = [
    w.title,
    queued ? "Waiting for a free agent" : null,
    w.trust === "admitted" ? "Let in by hand: a person merges it" : null,
    w.attempts > 0 ? `Revise round ${w.attempts}` : null,
    w.note,
    sessionId ? "Click to open the agent's session" : "Click to open the item",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <button
      type="button"
      onClick={open}
      title={hint}
      data-testid="pipeline-chip"
      data-step={w.step}
      className={cn(
        "-mx-1.5 flex min-h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-xs transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10",
        queued ? "text-muted-foreground" : "text-foreground",
      )}
    >
      <StatusDot tone={queued ? "idle" : tone} className="size-1.5 [&>span]:size-1.5" />
      {number && (
        <span className="shrink-0 text-muted-foreground tabular-nums" aria-hidden={false}>
          {number}
        </span>
      )}
      <span className="min-w-0 truncate">{w.title}</span>
      {w.trust === "admitted" && <ShieldAlert className="size-3 shrink-0 text-status-waiting" />}
      {w.attempts > 0 && !queued && (
        <RotateCcw className="size-3 shrink-0 text-muted-foreground" aria-label="Being revised" />
      )}
    </button>
  );
}

/** The state a station shows: someone is working there, or work there waits on you. */
export type StationState = "working" | "attention" | "off" | "empty" | "held";

/**
 * A stop on a rail: the marker, the step's name and the work at it. The marker is hollow until
 * work reaches the step, blue while an agent works there and amber when it needs you.
 */
export function Station({
  location,
  title,
  hint,
  items,
  queued = [],
  projectId,
  toneOf,
  max = MAX_LINES,
  note,
  off,
  end,
  className,
  children,
}: {
  /** Where handoffs animate from and to (`usePipelineMotion`). */
  location: string;
  title: string;
  /** What happens at this step and who does it, from the title (a tooltip). */
  hint: ReactNode;
  items: FactoryWorkItem[];
  queued?: FactoryWorkItem[];
  projectId: string;
  toneOf: (w: FactoryWorkItem) => Tone;
  max?: number;
  /** A short remark beside the name. */
  note?: ReactNode;
  /** Why the step is greyed out (reviews are off). */
  off?: StepOff | null;
  /** The rail stops here. */
  end?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const lines = [
    ...items.map((w) => ({ w, queued: false })),
    ...queued.map((w) => ({ w, queued: true })),
  ];
  const shown = all ? lines : lines.slice(0, lines.length === max + 1 ? max + 1 : max);
  const hidden = lines.length - shown.length;
  const tones = items.map(toneOf);
  const state: StationState = off
    ? "off"
    : tones.some((t) => t === "waiting" || t === "failed")
      ? "attention"
      : tones.includes("running")
        ? "working"
        : lines.length > 0
          ? "held"
          : "empty";
  return (
    <div
      className={cn("rail-station min-w-0", className)}
      data-testid="pipeline-node"
      data-node={title}
      data-state={state}
      data-flowing={tones.includes("running") && !off ? "" : undefined}
      data-end={end ? "" : undefined}
      title={off?.title}
    >
      <span className="rail-marker" data-transfer={location} aria-hidden />
      <div className="flex min-w-0 items-baseline gap-1.5 text-[13px] leading-5">
        <span
          className={cn(
            "min-w-0 truncate",
            state === "empty" || state === "off" ? "text-muted-foreground" : "font-medium",
          )}
          // An empty title keeps the station's from doubling the name's own tooltip.
          title={off ? "" : undefined}
        >
          <InfoHint label={title} term={title}>
            {off?.hint ?? hint}
          </InfoHint>
        </span>
        {note && <span className="shrink-0 text-2xs text-muted-foreground">{note}</span>}
        {state === "working" && <span className="sr-only">An agent is working here</span>}
        {state === "attention" && <span className="sr-only">Needs you</span>}
      </div>
      {children}
      {lines.length > 0 && (
        <div className="mt-1 flex min-w-0 flex-col">
          {shown.map(({ w, queued: waiting }) => (
            <WorkLine key={w.id} w={w} projectId={projectId} tone={toneOf(w)} queued={waiting} />
          ))}
          {(hidden > 0 || all) && lines.length > max && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              aria-expanded={all}
              className="-mx-1.5 flex min-h-6 items-center rounded-md px-1.5 pl-5 text-left text-2xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10"
            >
              {all ? "Show fewer" : `${hidden} more`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A stretch of rail with no station on it (the docs lane has no first step). */
export function Through() {
  return <div className="rail-through hidden @[56rem]:block" aria-hidden />;
}

/** The lane's name, at the start of its rail. */
export function LaneName({ type }: { type: WorkType }) {
  const Icon = laneIcons[type];
  const label = TYPE_LABEL[type];
  return (
    <div className="rail-lane min-w-0">
      <span className="flex items-center gap-1.5 text-[13px] leading-5 text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <InfoHint label={`the ${label} lane`} term={type === "docs" ? "Docs" : label}>
          {LANE_HELP[type]}
        </InfoHint>
      </span>
    </div>
  );
}

/** How a lane's rail joins the first lane's at either side of the wide layout. */
export function Junction({ side, row }: { side: "out" | "in"; row: "first" | "middle" | "last" }) {
  return (
    <div
      className="rail-junction hidden @[56rem]:block"
      data-side={side}
      data-row={row}
      aria-hidden
    />
  );
}

/** How many items went back to their builder from this review, shown only when there are any. */
export function Revising({ count, off }: { count: number; off?: StepOff | null }) {
  if (count === 0 || off) return null;
  return (
    <span className="inline-flex items-center gap-1" data-testid="pipeline-revise">
      <RotateCcw className="size-3" aria-hidden />
      <InfoHint label="Revising" term={`${count} revising`}>
        {REVISE_HELP}
      </InfoHint>
    </span>
  );
}
