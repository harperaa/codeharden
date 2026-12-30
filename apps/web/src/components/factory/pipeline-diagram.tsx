import type { FactoryStatus, FactoryWorkItem, PipelineStep, WorkType } from "@codeden/contracts";
import { Fragment } from "react";
import { statusTone, type Tone } from "@/lib/format";
import { useSnapshot } from "@/lib/queries";
import { IntakeNotes } from "./intake-notes";
import { issueHelp, reviewStepOff, stepHelp, stepLabel } from "./meta";
import { Junction, LaneName, Revising, Station, Through } from "./pipeline-parts";
import { usePipelineMotion } from "./use-pipeline-motion";

/**
 * The factory's pipelines as a live diagram (§10.1), drawn like a commit graph: intake, then one
 * rail per type of work (bugs, features, docs) that branches off and joins again at Merge. Every
 * work item sits under the station it is at; clicking it opens the agent session working on it
 * (or the item, when no agent has it yet). See `pipeline-parts.tsx` for how it adapts to width.
 */

type LaneStep = "reproduce" | "analyze" | "implement" | "review";

/** Each lane's steps by column: investigate, build, review. Docs start at the build. */
const LANES: { type: WorkType; steps: (LaneStep | null)[] }[] = [
  { type: "bug", steps: ["reproduce", "implement", "review"] },
  { type: "feature", steps: ["analyze", "implement", "review"] },
  { type: "docs", steps: [null, "implement", "review"] },
];
const ROWS = ["first", "middle", "last"] as const;

/** Who does a step, said at the end of its hint. */
const DOER: Record<LaneStep, string> = {
  reproduce: "Done by an agent in its own worktree.",
  analyze: "Done by an agent that only reads.",
  implement: "Done by an agent in its own worktree.",
  review: "Done by a reviewer agent in its own worktree.",
};

/** Where an item is drawn: its lane (null before classification) and its station. */
function place(w: FactoryWorkItem): { lane: WorkType | null; node: PipelineStep } {
  // Items from before the pipelines existed have no type once they started: the feature lane.
  const lane = w.type ?? (w.step === "intake" ? null : "feature");
  if (w.step === "queued") {
    if (lane === "bug") return { lane, node: "reproduce" };
    if (lane === "feature") return { lane, node: "analyze" };
    return { lane, node: "implement" };
  }
  return { lane, node: w.step };
}

/** The live pipeline diagram of a software or dark factory. */
export function PipelineDiagram({ f }: { f: FactoryStatus }) {
  const { data } = useSnapshot();
  const projectId = f.projectId;
  const autoMerge = f.limits.autoMerge;
  const sessionStatus = new Map(data?.sessions.map((s) => [s.id, s.status]) ?? []);
  const toneOf = (w: FactoryWorkItem): Tone => {
    const status = w.activeSessionId ? sessionStatus.get(w.activeSessionId) : undefined;
    if (w.stage === "escalated" || w.specApproval === "pending") return "waiting";
    if (w.step === "merge") return w.stage === "watching" ? "running" : "waiting";
    return status ? statusTone[status] : "idle";
  };
  const live = [...f.backlog, ...f.inProgress, ...f.recent.filter((w) => w.stage === "escalated")];
  const flowRef = usePipelineMotion(
    projectId,
    live.map((item) => {
      const { lane, node } = place(item);
      return { item, place: node === "merge" || node === "intake" ? node : `${lane}-${node}` };
    }),
  );
  const at = (lane: WorkType | null, node: PipelineStep, queued = false) =>
    live.filter((w) => {
      const p = place(w);
      return p.lane === lane && p.node === node && (w.step === "queued") === queued;
    });
  const revising = (lane: WorkType) =>
    live.filter((w) => w.type === lane && w.step === "implement" && w.attempts > 0).length;
  const dark = f.mode === "dark_factory";

  return (
    <div ref={flowRef} className="pipeline-flow @container" data-testid="pipeline-diagram">
      <div className="rail-grid">
        <Station
          location="intake"
          title="Intake"
          hint={
            <>
              {issueHelp(dark)} {stepHelp("intake", null, autoMerge)}
            </>
          }
          items={at(null, "intake")}
          projectId={projectId}
          toneOf={toneOf}
          className="rail-intake"
        >
          <IntakeNotes f={f} />
        </Station>
        {LANES.map(({ type, steps }, row) => (
          <section key={type} className="contents" data-testid="pipeline-lane" data-lane={type}>
            <Junction side="out" row={ROWS[row] ?? "middle"} />
            <LaneName type={type} />
            {steps.map((step, column) =>
              step === null ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: the columns never change
                <Through key={column} />
              ) : (
                <Fragment key={step}>
                  <Station
                    location={`${type}-${step}`}
                    title={stepLabel(step, type)}
                    hint={
                      <>
                        {stepHelp(step, type, autoMerge)}{" "}
                        {step === "review" && type === "docs" ? "Done by CI." : DOER[step]}
                      </>
                    }
                    items={at(type, step)}
                    queued={at(type, step, true)}
                    projectId={projectId}
                    toneOf={toneOf}
                    off={reviewStepOff(step, type, f.tuning)}
                    note={
                      step === "review" && (
                        <Revising
                          count={revising(type)}
                          off={reviewStepOff(step, type, f.tuning)}
                        />
                      )
                    }
                  />
                </Fragment>
              ),
            )}
            <Junction side="in" row={ROWS[row] ?? "middle"} />
          </section>
        ))}
        <Station
          location="merge"
          title={stepLabel("merge", null)}
          hint={stepHelp("merge", null, autoMerge)}
          note={autoMerge ? "automatic" : "by you, on GitHub"}
          items={live.filter((w) => w.step === "merge")}
          projectId={projectId}
          toneOf={toneOf}
          max={6}
          end
          className="rail-merge"
        />
      </div>
    </div>
  );
}
