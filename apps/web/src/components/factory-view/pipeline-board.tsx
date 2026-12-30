import { type FactoryStatus, REVIEWS_OFF_HINT, reviewsEnabled } from "@codeden/contracts";
import { ChevronDown, UserRound } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { InfoHint } from "@/components/common/info-hint";
import { FactoryGuideLink } from "@/components/factory/factory-guide";
import { FlowSignal } from "@/components/factory/flow-signal";
import { usePipelineMotion } from "@/components/factory/use-pipeline-motion";
import { GUIDE_ANCHOR } from "@/lib/factory-guide";
import { cn } from "@/lib/utils";
import { HeldIssues } from "./held-issues";
import { useWide } from "./hooks";
import { NeedsYouCard } from "./need-actions";
import { ScoutCard } from "./scout-card";
import {
  describeMoves,
  NEEDS_YOU_LABEL,
  placesOf,
  REVIEWING_OFF_HINT,
  VIEW_STAGES,
  type ViewCard,
  type ViewPipeline,
  type ViewPlace,
  type ViewStageId,
} from "./stages";
import { ViewCardButton } from "./view-card";

/**
 * Announces card moves politely ("#142 moved to Reviewing.") as the status changes; nothing on
 * the first render, so opening the view doesn't read every card out.
 */
function useMoveAnnouncement(pipeline: ViewPipeline): string {
  const before = useRef<Map<string, ViewPlace> | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const prev = before.current;
    before.current = placesOf(pipeline);
    if (!prev) return;
    const lines = describeMoves(prev, pipeline);
    if (lines.length === 0) return;
    setMessage(
      lines.length > 4
        ? `${lines.slice(0, 4).join(" ")} And ${lines.length - 4} more.`
        : lines.join(" "),
    );
  }, [pipeline]);
  return message;
}

function Cards({
  cards,
  now,
  onOpen,
  empty,
}: {
  cards: ViewCard[];
  now: number;
  onOpen: (card: ViewCard) => void;
  /** "Nothing here", with a link to the guide's section about this stage. */
  empty?: { text: string; guide: string };
}) {
  if (cards.length === 0)
    return empty ? (
      <p className="px-1.5 py-2 text-xs text-muted-foreground">
        {empty.text}.{" "}
        <FactoryGuideLink section={empty.guide} className="text-muted-foreground">
          How it works
        </FactoryGuideLink>
      </p>
    ) : null;
  return (
    <ul className="flex flex-col gap-1.5">
      {cards.map((c) => (
        <li key={c.item.id}>
          <ViewCardButton card={c} now={now} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** One stage: a labelled region, a column on wide screens and a collapsible section below. */
function Stage({
  stage,
  running,
  failed,
  label,
  hint,
  count,
  wide,
  off,
  children,
}: {
  stage: ViewStageId;
  running: number;
  failed: number;
  label: string;
  hint: string;
  count: number;
  wide: boolean;
  /** Its heading is greyed out (reviews are off), with this tooltip on hover. */
  off?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  const [open, setOpen] = useState(count > 0);
  const flow = { "data-column": stage, "data-busy": running || undefined };
  const heading = (
    <span className="flex min-w-0 flex-1 items-baseline gap-2" title={off}>
      <span
        id={headingId}
        className={cn("truncate text-sm font-semibold", off && "text-muted-foreground")}
        data-off={off ? "" : undefined}
      >
        {label}
      </span>
      <span className="text-sm text-muted-foreground tabular-nums">{count}</span>
      {running > 0 ? (
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-status-running">
          <FlowSignal /> {running}
          <span className="sr-only"> active</span>
        </span>
      ) : failed > 0 ? (
        <span className="ml-auto shrink-0 text-xs text-status-failed">{failed} failed</span>
      ) : null}
    </span>
  );
  if (wide)
    return (
      <section
        aria-labelledby={headingId}
        {...flow}
        className="flow-column relative flex min-h-0 min-w-0 flex-col rounded-xl"
        data-testid="factory-view-stage"
        data-stage={label}
      >
        <header
          data-transfer={stage}
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-t-xl pr-2.5 pl-3.5"
        >
          {heading}
          <InfoHint label={label} className="shrink-0">
            {hint}
          </InfoHint>
        </header>
        <div className="flow-rail mb-2 shrink-0" aria-hidden />
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2 scroll-thin">
          {children}
        </div>
      </section>
    );
  return (
    <section
      aria-labelledby={headingId}
      {...flow}
      className="flow-column rounded-xl"
      data-testid="factory-view-stage"
      data-stage={label}
    >
      <button
        type="button"
        data-transfer={stage}
        className="flex w-full items-center gap-1.5 rounded-xl px-3 py-2.5 text-left"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDown
          className={cn(
            "size-3.5 text-muted-foreground transition-transform",
            !open && "-rotate-90",
          )}
          aria-hidden
        />
        {heading}
      </button>
      {open && <div className="flow-rail mb-2" aria-hidden />}
      {open && <div className="px-2 pb-2">{children}</div>}
    </section>
  );
}

/**
 * The lane of work waiting on a person (`factoryNeed`): PRs to merge, stopped work to retry or
 * dismiss, agents' questions. Each card says what it needs and offers the action.
 */
function NeedsYou({
  cards,
  now,
  onOpen,
  wide,
  projectId,
}: {
  cards: ViewCard[];
  now: number;
  onOpen: (card: ViewCard) => void;
  wide: boolean;
  projectId: string;
}) {
  const headingId = useId();
  const [expanded, setExpanded] = useState(true);
  if (cards.length === 0)
    return (
      <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <UserRound className="size-3" aria-hidden /> Nothing waits on you.
        <FactoryGuideLink section={GUIDE_ANCHOR.needsYou} className="text-muted-foreground">
          What lands here?
        </FactoryGuideLink>
      </p>
    );
  return (
    <section
      aria-labelledby={headingId}
      // On wide screens the lane takes at most about a third of the height and scrolls, so a
      // long list never pushes the pipeline out of reach.
      className={cn(
        "flex flex-col rounded-xl bg-status-waiting/[0.08] p-2",
        wide && "max-h-[min(36vh,21rem)] shrink-0",
      )}
      data-testid="factory-view-needs-you"
    >
      <h2
        data-transfer="needs_you"
        id={headingId}
        className="flex shrink-0 items-center gap-2 px-1 text-sm font-semibold text-status-waiting"
      >
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-h-7 shrink-0 items-center gap-2 rounded-md px-1 hover:bg-status-waiting/10 pointer-coarse:min-h-11"
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown
            className={cn("size-4 motion-safe:transition-transform", !expanded && "-rotate-90")}
          />
          <span className="whitespace-nowrap">{NEEDS_YOU_LABEL}</span>
          <span className="tabular-nums">{cards.length}</span>
        </button>
        <FactoryGuideLink
          section={GUIDE_ANCHOR.needsYou}
          className="ml-auto shrink-0 text-xs font-normal whitespace-nowrap text-muted-foreground"
        >
          Why is this here?
        </FactoryGuideLink>
      </h2>
      {expanded && (
        <ul
          className={cn(
            "mt-1 grid gap-1.5",
            wide
              ? "min-h-0 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] overflow-y-auto scroll-thin"
              : "grid-cols-1 sm:grid-cols-2",
          )}
          data-testid="factory-view-needs-you-list"
        >
          {cards.map((c) => (
            <li key={c.item.id}>
              <NeedsYouCard card={c} now={now} onOpen={onOpen} projectId={projectId} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Factory view's pipeline: Intake → Identify type → Building → Reviewing → Merge queue → Merged. */
export function PipelineBoard({
  f,
  pipeline,
  now,
  onOpen,
}: {
  f: FactoryStatus;
  pipeline: ViewPipeline;
  now: number;
  onOpen: (card: ViewCard) => void;
}) {
  const wide = useWide();
  const announcement = useMoveAnnouncement(pipeline);
  const flowRef = usePipelineMotion(f.projectId, [
    ...Object.values(pipeline.stages).flat(),
    ...pipeline.needsYou,
  ]);
  const scout = f.mode === "dark_factory" ? f.scout : null;
  const ignored = f.ignored.length;
  const reviewsOff = !reviewsEnabled(f.tuning);
  // Held issues sit under Intake, beside the scout: the loop skips them until released.
  const extra = (id: ViewStageId) => (id === "intake" ? (scout ? 1 : 0) + f.held.length : 0);
  return (
    <div
      ref={flowRef}
      className={cn("pipeline-flow flex min-h-0 flex-col gap-3", wide && "flex-1")}
    >
      <div
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="factory-view-live"
      >
        {announcement}
      </div>
      <NeedsYou
        cards={pipeline.needsYou}
        now={now}
        onOpen={onOpen}
        wide={wide}
        projectId={f.projectId}
      />
      <div
        // Six columns that never squeeze a card below a readable width: past that the pipeline
        // scrolls sideways instead.
        className={cn(
          wide
            ? "grid min-h-[20rem] flex-1 grid-cols-[repeat(6,minmax(9.75rem,1fr))] gap-2 overflow-x-auto scroll-thin"
            : "flex flex-col gap-2",
        )}
        data-testid="factory-view-pipeline"
      >
        {VIEW_STAGES.map((stage) => {
          const cards = pipeline.stages[stage.id];
          const off = stage.id === "reviewing" && reviewsOff;
          return (
            <Stage
              key={stage.id}
              stage={stage.id}
              failed={cards.filter((c) => c.state === "failed").length}
              running={
                cards.filter((c) => c.state === "running").length +
                Number(stage.id === "intake" && !!scout && scout.phase !== "idle")
              }
              label={stage.label}
              hint={off ? REVIEWING_OFF_HINT : stage.hint}
              count={cards.length + extra(stage.id)}
              wide={wide}
              off={off ? REVIEWS_OFF_HINT : undefined}
            >
              <div className="flex flex-col gap-1.5">
                {stage.id === "intake" && scout && (
                  <ScoutCard scout={scout} projectId={f.projectId} />
                )}
                <Cards
                  cards={cards}
                  now={now}
                  onOpen={onOpen}
                  empty={
                    stage.id === "intake" && (scout || f.held.length > 0)
                      ? undefined
                      : { text: "Nothing here", guide: GUIDE_ANCHOR[stage.id] }
                  }
                />
                {stage.id === "intake" && <HeldIssues held={f.held} />}
                {stage.id === "intake" && ignored > 0 && (
                  <p
                    className="px-1 text-2xs text-status-waiting"
                    title="Issues from authors who aren't trusted. Let them in from the factory panel."
                  >
                    {ignored} ignored (untrusted authors)
                  </p>
                )}
              </div>
            </Stage>
          );
        })}
      </div>
    </div>
  );
}
