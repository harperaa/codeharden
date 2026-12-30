import {
  Bug,
  ChevronRight,
  ClipboardCheck,
  Eye,
  GitBranch,
  GitMerge,
  Hammer,
  Hand,
  Headset,
  type LucideIcon,
  RotateCcw,
  ScanSearch,
  Search,
  Telescope,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { memo, useSyncExternalStore } from "react";
import { providerHue, providerMark } from "@/components/common/provider-logos";
import { cn } from "@/lib/utils";
import { type ActivityKind, bubbleOf } from "../scene/activity";
import type { AgentStatus, SceneAgent } from "../scene/agents";
import { waitsOnPerson } from "../scene/storeys";
import { ACTIVITY_ICON } from "./activity-icons";
import { type TagGlyph, tagOf } from "./tags";
import type { ActivityStore } from "./use-activity";

/**
 * The labels over Floor mode's crew (#476), one per figure: who it is (its issue and step) and,
 * from close up, what it is doing right now. Somebody who needs you has the only filled, amber
 * label on the floor; a failure is red; everyone else's is quiet. From far away the quiet ones
 * shrink to their step, then to the issue number (`data-size`, set as the camera zooms). `label-layout.ts`
 * says where each one goes.
 */

const GLYPH: Record<TagGlyph, LucideIcon> = {
  reproducing: Bug,
  analyzing: Search,
  implementing: Hammer,
  revising: RotateCcw,
  reviewing: ClipboardCheck,
  rebasing: GitBranch,
  merging: GitMerge,
  watching_ci: Eye,
  pm: Headset,
  scout: Telescope,
  area: ScanSearch,
};

const DOT: Record<AgentStatus, string> = {
  working: "bg-status-running",
  thinking: "bg-status-running/70",
  approval: "bg-status-waiting",
  blocked: "bg-status-idle",
  done: "bg-status-done",
  idle: "bg-status-idle",
};

export type Tone = "needs-you" | "failed" | "quiet";

export function toneOf(a: Pick<SceneAgent, "status" | "blockedOn" | "failed">): Tone {
  if (a.failed && a.status !== "done") return "failed";
  return waitsOnPerson(a) ? "needs-you" : "quiet";
}

/** How important a label is when they compete for room. */
export function rankOf(a: SceneAgent, open: boolean): number {
  if (open) return 5;
  const tone = toneOf(a);
  if (tone !== "quiet") return tone === "needs-you" ? 4 : 3;
  return a.status === "working" || a.status === "thinking" ? 2 : 1;
}

const SHELL =
  "absolute top-0 left-0 flex h-5.5 items-center gap-1 rounded-md border px-1.5 text-2xs leading-none font-medium whitespace-nowrap opacity-0 transition-opacity duration-200 will-change-transform data-[shown=true]:opacity-100 motion-reduce:transition-none";
const TONES: Record<Tone, string> = {
  "needs-you":
    "h-6 border-transparent bg-primary px-2 font-semibold text-primary-foreground shadow-[0_2px_10px_-2px_var(--primary)]",
  failed: "h-6 border-status-failed/60 bg-popover px-2 text-popover-foreground shadow-md",
  quiet:
    "border-border bg-popover/90 text-popover-foreground shadow-sm data-[size=compact]:h-4.5 data-[size=compact]:gap-1 data-[size=compact]:border-transparent data-[size=compact]:bg-popover/75 data-[size=compact]:px-1.5 data-[size=compact]:text-3xs data-[size=compact]:text-muted-foreground data-[size=compact]:shadow-none",
};
/** Left out of a compact label. */
const DETAIL = "group-data-[size=compact]/label:hidden";
/** Only in a full one. */
const FULL = "hidden group-data-[size=full]/label:flex";

/** A provider's mark from its bundled paths, or its monogram. */
function MarkGlyph({ provider, className }: { provider: string; className?: string }) {
  const mark = providerMark(provider);
  if (!mark) {
    const hue = providerHue(provider);
    return (
      <span
        className={cn(
          "inline-flex items-center justify-center rounded-full text-[8px] font-bold uppercase",
          className,
        )}
        style={{ background: `oklch(0.72 0.12 ${hue} / 0.2)`, color: `oklch(0.6 0.14 ${hue})` }}
      >
        {provider.charAt(0)}
      </span>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      {mark.map((p) => (
        <path
          key={p.d.slice(0, 24)}
          d={p.d}
          fill={p.fill ?? "currentColor"}
          fillRule={p.evenOdd ? "evenodd" : "nonzero"}
        />
      ))}
    </svg>
  );
}

/**
 * One agent's activity now: its own subscription to the store, so a new activity re-renders only
 * that agent's label, not the whole crew (a busy floor has many changes a second).
 */
const Doing = memo(function Doing({
  sessionId,
  store,
  pinned,
}: {
  sessionId: string | null;
  store: ActivityStore;
  pinned: boolean;
}) {
  const key = useSyncExternalStore(store.subscribe, () => {
    const b = bubbleOf(store.get(sessionId), Date.now(), pinned);
    return b ? JSON.stringify([b.activity.kind, b.activity.text]) : "";
  });
  if (!key) return null;
  const [kind, text] = JSON.parse(key) as [ActivityKind, string];
  const Icon = ACTIVITY_ICON[kind];
  return (
    <span
      className={cn("min-w-0 items-center gap-1 text-muted-foreground", FULL)}
      data-testid="factory-view-floor-bubble"
      data-kind={kind}
    >
      <span className="mx-0.5 h-2.5 w-px bg-border" />
      <Icon className="size-3 shrink-0" />
      <span className="max-w-40 truncate font-normal">{text}</span>
    </span>
  );
});

/** Points at a figure outside the view, from the edge its label waits at. */
const Pointer = () => (
  <ChevronRight
    className="-mr-0.5 hidden size-3 shrink-0 rotate-(--toward) group-data-[edge=true]/label:block"
    strokeWidth={3}
  />
);

export function FigureLabel({
  agent,
  store,
  live,
  pinned,
}: {
  agent: SceneAgent;
  store: ActivityStore;
  /** Its session is live enough to have an activity. */
  live: boolean;
  /** Its card is open: its latest activity stays. */
  pinned: boolean;
}) {
  const { text, glyph } = tagOf(agent);
  const tone = toneOf(agent);
  const Icon = GLYPH[glyph];
  return (
    <div
      aria-hidden
      data-label
      className={cn("group/label", SHELL, TONES[tone], pinned && "ring-1 ring-primary")}
      data-testid="factory-view-floor-tag"
      data-tone={tone}
    >
      {tone === "needs-you" && <Hand className="size-3.5 shrink-0" strokeWidth={2.4} />}
      {tone === "failed" && <TriangleAlert className="size-3.5 shrink-0 text-status-failed" />}
      {tone === "quiet" && (
        <>
          <span className={cn("size-1.5 shrink-0 rounded-full", DOT[agent.status])} />
          {agent.providerId && (
            <MarkGlyph provider={agent.providerId} className={cn("size-3 shrink-0", DETAIL)} />
          )}
        </>
      )}
      {tone === "needs-you" && <span>Needs you</span>}
      {tone === "failed" && <span>Failed</span>}
      <span className={cn("tabular-nums", tone !== "quiet" && "font-medium opacity-75")}>
        {text}
      </span>
      {tone === "quiet" && <Icon className={cn("size-3 text-muted-foreground", DETAIL)} />}
      {tone === "quiet" && live && (
        <Doing sessionId={agent.sessionId} store={store} pinned={pinned} />
      )}
      <Pointer />
    </div>
  );
}

/** The repair bay's label, seen from afar: how many stopped items wait there for you. */
export function BayLabel({ count }: { count: number }) {
  return (
    <div
      aria-hidden
      data-label
      className={cn("group/label", SHELL, "border-primary/60 bg-popover text-popover-foreground")}
      data-testid="factory-view-floor-bay-label"
    >
      <Wrench className="size-3 shrink-0 text-primary" />
      <span className="tabular-nums">{count} stopped</span>
      <Pointer />
    </div>
  );
}
