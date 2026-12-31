import type {
  VerificationMeasures,
  VerificationOpenItem,
  VerificationProjectView,
  VerificationTrendPoint,
} from "@codeden/contracts";
import { useState } from "react";
import { TrendChart, type TrendSeries } from "@/components/harden/dashboard/trend-chart";
import { Button } from "@/components/ui/button";
import { useProject } from "@/lib/queries";
import { AcceptDialog, EscapeDialog, RunsDialog } from "./dialogs";
import { FollowedRows } from "./followed";
import { LearningSection } from "./learning-section";
import { ProjectRows3b } from "./project-3b";
import { ProjectLine } from "./project-line";
import { AllowSizeDialog, isOversize } from "./size-allowance";
import { dur, pct, usd, useVerificationActions, words } from "./use-verification";
import { isFolded, useVerificationView } from "./view-state";

/** One project's block of the Verification page (`docs/codeharden-verification-page.md`). */

const OPEN_ROWS = 5;
const CAUSE_COLORS = [
  "text-[#c026d3] dark:text-[#e879f9]",
  "text-[#0f766e] dark:text-[#2dd4bf]",
  "text-[#7c3aed] dark:text-[#a78bfa]",
  "text-[#be185d] dark:text-[#f472b6]",
  "text-[#0e7490] dark:text-[#67e8f9]",
];
const LINE = "text-[#4338ca] dark:text-[#818cf8]";

/** A figure with what it counts in its tooltip. */
export function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <span className="whitespace-nowrap" title={hint}>
      <span className="text-muted-foreground">{label}</span>{" "}
      <span className="font-medium tabular-nums">{value}</span>
    </span>
  );
}

/** The headline figures of a window, as §3.5's sketch lays them out. */
export function Figures({ m, days }: { m: VerificationMeasures; days: number }) {
  const w = `over the last ${days} days`;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="verification-figures">
      <Figure
        label="First pass"
        value={pct(m.firstPassRate)}
        hint={`Finished pull requests whose first run passed with no fix round, ${w} (${m.finishedPrs} finished)`}
      />
      <Figure
        label="Time to verified"
        value={`${dur(m.timeToVerified.medianMs)} (p90 ${dur(m.timeToVerified.p90Ms)})`}
        hint={`Median and p90 from a pull request's first run to its passed run, ${w}`}
      />
      <Figure
        label="Cost per verified"
        value={usd(m.costPerVerifiedUsd)}
        hint={`Model cost of every run and fix round of finished pull requests ÷ verified ones, ${w}`}
      />
      <Figure
        label="Fix rounds"
        value={m.fixRounds.mean === null ? "–" : m.fixRounds.mean.toFixed(1)}
        hint={`Mean fix rounds per finished pull request, ${w}; ${m.fixRounds.limitReached} reached the limit`}
      />
      <Figure
        label="Flaky"
        value={pct(m.flakyRate)}
        hint={`CI and local test results marked flaky ÷ those executed, ${w}`}
      />
      <Figure
        label="Overrides"
        value={String(m.overrides.accept + m.overrides.acknowledge + m.overrides.merged_unverified)}
        hint={`Accepts ${m.overrides.accept}, Dashboard acknowledgements ${m.overrides.acknowledge}, merged unverified ${m.overrides.merged_unverified}, ${w}`}
      />
      <Figure
        label="Escapes"
        value={`${m.escapes.count} of ${m.escapes.verifiedMerges} merges`}
        hint={`Problems recorded against verified pull requests merged ${w}`}
      />
    </div>
  );
}

/** The trend charts: first pass, time to verified and cost, one point per day. */
export function Trend({ range, series }: { range: string[]; series: VerificationTrendPoint[] }) {
  const chart = (label: string, hint: string, values: Array<number | null>): TrendSeries => ({
    label,
    hint,
    days: range,
    lines: [{ id: label, name: label, colorClass: LINE, values }],
    total: values,
  });
  const charts = [
    chart(
      "First pass %",
      "Per day: finished pull requests whose first run passed with no fix round",
      series.map((p) => (p.firstPassRate === null ? null : Math.round(p.firstPassRate * 100))),
    ),
    chart(
      "Time to verified (min)",
      "Per day: the median minutes from first run to a passed run",
      series.map((p) =>
        p.timeToVerifiedMs === null ? null : Math.round(p.timeToVerifiedMs / 60_000),
      ),
    ),
    chart(
      "Cost per verified ($)",
      "Per day: model cost per verified pull request",
      series.map((p) =>
        p.costPerVerifiedUsd === null ? null : Math.round(p.costPerVerifiedUsd * 100) / 100,
      ),
    ),
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {charts.map((c) => (
        <TrendChart key={c.label} series={c} />
      ))}
    </div>
  );
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-2 py-1 text-xs sm:grid-cols-[8rem_1fr]">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function openText(o: VerificationOpenItem): string {
  if (o.state === "running") return "running";
  if (o.state === "not_verified") return `not verified${o.why ? `: ${o.why}` : ""}`;
  const causes = o.failures.map((f) => words(f.cause ?? f.check)).join(", ");
  const rounds = o.fixRounds ? ` after ${o.fixRounds} round${o.fixRounds === 1 ? "" : "s"}` : "";
  return `${o.state === "needs_person" ? "needs you" : "failed"}${rounds}${causes ? `: ${causes}` : ""}`;
}

export function ProjectBlock({
  view,
  range,
  days,
}: {
  view: VerificationProjectView;
  range: string[];
  days: number;
}) {
  const project = useProject(view.projectId);
  const name = project?.name ?? view.projectId;
  const repo = project?.kind === "github" ? project.github : null;
  const folded = useVerificationView((s) => isFolded(s.folded, view.projectId));
  const toggleFold = useVerificationView((s) => s.toggleFold);
  const [shown, setShown] = useState(OPEN_ROWS);
  const [accepting, setAccepting] = useState<VerificationOpenItem | null>(null);
  const [allowing, setAllowing] = useState<VerificationOpenItem | null>(null);
  const [runsOf, setRunsOf] = useState<number | null>(null);
  const [escaping, setEscaping] = useState(false);
  const { verify } = useVerificationActions();
  const m = view.measures;
  const failing = Object.entries(m.failuresByCause).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  return (
    <section
      aria-label={name}
      className="border-b border-border"
      data-testid="verification-project"
    >
      <ProjectLine
        view={view}
        name={name}
        days={days}
        folded={folded}
        onToggle={() => toggleFold(view.projectId)}
      />
      {!folded && (
        <div className="space-y-2 px-4 pb-3 sm:px-10">
          <Figures m={m} days={days} />
          <Row label="Open items">
            {view.open.length === 0 ? (
              <span className="text-muted-foreground">Nothing open.</span>
            ) : (
              <ul className="space-y-1" data-testid="verification-open">
                {view.open.slice(0, shown).map((o) => (
                  <li key={o.runId} className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="font-medium hover:underline"
                      onClick={() => setRunsOf(o.prNumber)}
                    >
                      #{o.prNumber}
                    </button>
                    <span className="min-w-0 break-words">{openText(o)}</span>
                    {o.accepted && <span className="text-muted-foreground">accepted</span>}
                    {repo && (
                      <a
                        className="text-primary hover:underline"
                        href={`https://github.com/${repo.owner}/${repo.repo}/pull/${o.prNumber}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open PR
                      </a>
                    )}
                    {isOversize(o) && (
                      <Button size="xs" variant="outline" onClick={() => setAllowing(o)}>
                        Allow size…
                      </Button>
                    )}
                    {o.state !== "running" && !o.accepted && (
                      <Button size="xs" variant="outline" onClick={() => setAccepting(o)}>
                        Accept…
                      </Button>
                    )}
                    {o.state !== "running" && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={verify.isPending}
                        onClick={() =>
                          verify.mutate({ projectId: view.projectId, prNumber: o.prNumber })
                        }
                      >
                        Verify
                      </Button>
                    )}
                  </li>
                ))}
                {view.open.length > shown && (
                  <li>
                    <Button size="xs" variant="ghost" onClick={() => setShown(shown + OPEN_ROWS)}>
                      Show {Math.min(OPEN_ROWS, view.open.length - shown)} more
                    </Button>
                  </li>
                )}
              </ul>
            )}
          </Row>
          <FollowedRows view={view} onOpenPr={setRunsOf} />
          <Row label="Most failing">
            {failing.length === 0
              ? "–"
              : failing
                  .slice(0, 6)
                  .map(([cause, n]) => `${words(cause)} ${n}`)
                  .join(" · ")}
          </Row>
          <Row label="Slowest">
            {m.slowestChecks.length === 0
              ? "–"
              : m.slowestChecks
                  .slice(0, 4)
                  .map((c) => `${words(c.check)} p50 ${dur(c.p50Ms)} p90 ${dur(c.p90Ms)}`)
                  .join(" · ")}
          </Row>
          {view.causes.length > 0 && (
            <Row label="Causes">
              <TrendChart
                series={{
                  label: "Failures per day, top causes",
                  hint: "Failed checks per day, one per check per head, for the five most frequent causes",
                  days: range,
                  lines: view.causes.map((c, i) => ({
                    id: c.cause,
                    name: words(c.cause),
                    colorClass: CAUSE_COLORS[i] ?? LINE,
                    values: c.counts,
                  })),
                  total: range.map((_, d) =>
                    view.causes.reduce((s, c) => s + (c.counts[d] ?? 0), 0),
                  ),
                }}
              />
            </Row>
          )}
          <Row label="Escapes">
            <div className="flex flex-wrap items-center gap-2">
              {view.escapes.length === 0 ? (
                <span className="text-muted-foreground">None recorded.</span>
              ) : (
                view.escapes.slice(0, 5).map((e) => (
                  <span key={e.id} title={e.note}>
                    #{e.prNumber} ({words(e.source)}
                    {e.ref ? ` #${e.ref}` : ""}, {words(e.shouldHaveCaught)})
                  </span>
                ))
              )}
              <Button size="xs" variant="ghost" onClick={() => setEscaping(true)}>
                Record escape…
              </Button>
            </div>
          </Row>
          <ProjectRows3b view={view} days={days} />
          <Row label="Lessons">
            <LearningSection projectId={view.projectId} />
          </Row>
          <Row label="Trend">
            <Trend range={range} series={view.series} />
          </Row>
        </div>
      )}
      <AcceptDialog
        projectId={view.projectId}
        item={accepting}
        onClose={() => setAccepting(null)}
      />
      <AllowSizeDialog
        projectId={view.projectId}
        item={allowing}
        onClose={() => setAllowing(null)}
      />
      <RunsDialog projectId={view.projectId} prNumber={runsOf} onClose={() => setRunsOf(null)} />
      <EscapeDialog projectId={view.projectId} open={escaping} onClose={() => setEscaping(false)} />
    </section>
  );
}
