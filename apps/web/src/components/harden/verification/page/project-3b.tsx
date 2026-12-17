import type {
  VerificationCaughtBefore,
  VerificationCiDocsOnly,
  VerificationMergeOrderEntry,
  VerificationOriginRow,
  VerificationPage,
  VerificationProjectView,
  VerificationWaiting,
} from "@codeden/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { type CandidateDecision, CandidateDialog, ToolsDialog } from "./dialogs-3b";
import { LocalTestsRow } from "./local-tests";
import { Figure, Row } from "./project-block";
import { ReviewerRow } from "./reviewer-class";
import { dur, pct, usd, useVerificationActions, words } from "./use-verification";

/**
 * The Verification page's phase 3b headings (`docs/codeharden-verification-page.md`): waiting,
 * process, classes, factory vs verification, outside review and fix-forward candidates, per
 * project, and the All projects line's figures.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function waitingText(w: VerificationWaiting): string {
  return [
    `waiting on you ${dur(w.needsPerson.medianMs)} median (${plural(w.needsPerson.count, "wait")})`,
    `verified to merge ${dur(w.verifiedToMerge.medianMs)} median`,
    `approvals ${dur(w.approvals.totalMs || null)} in all (${plural(w.approvals.count, "approval")})`,
  ].join(" · ");
}

function originsText(rows: VerificationOriginRow[]): string {
  return rows
    .map(
      (o) =>
        `${o.origin === "factory" ? "Factory" : "Verification"}: ${pct(o.firstPassRate)} first pass, ${usd(o.costPerVerifiedUsd)} per verified, ${o.fixRoundsMean === null ? "–" : o.fixRoundsMean.toFixed(1)} fix rounds (${plural(o.finishedPrs, "PR")})`,
    )
    .join(" · ");
}

/** The All projects line's 3b figures, beside the headline ones. */
export function AllFigures3b({ all, days }: { all: VerificationPage["all"]; days: number }) {
  const w = `over the last ${days} days`;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="verification-all-3b">
      <Figure
        label="Waiting on you"
        value={dur(all.waiting.needsPerson.medianMs)}
        hint={`Median time a run that needs you waited for a new run, an accept or a merge, ${w} (${all.waiting.needsPerson.count} waits)`}
      />
      <Figure
        label="Approvals"
        value={dur(all.waiting.approvals.totalMs || null)}
        hint={`Time agents of pull requests the record knows waited on approvals, ${w} (${all.waiting.approvals.count})`}
      />
      <CaughtFigure c={all.caughtBefore} w={w} />
      <DocsFigure c={all.ciDocsOnly} w={w} />
      {all.origins.length > 1 && (
        <Figure
          label="Factory vs verification"
          value={all.origins.map((o) => pct(o.firstPassRate)).join(" / ")}
          hint={`First pass of the factory's pull requests / verification's, ${w}. ${originsText(all.origins)}`}
        />
      )}
    </div>
  );
}

function CaughtFigure({ c, w }: { c: VerificationCaughtBefore; w: string }) {
  return (
    <Figure
      label="Caught before PR"
      value={pct(c.rate)}
      hint={`Preflights that failed whose pull request opened without that failure, ${w} (${c.caught} of ${c.failed})`}
    />
  );
}

function DocsFigure({ c, w }: { c: VerificationCiDocsOnly; w: string }) {
  return (
    <Figure
      label="CI on docs-only pushes"
      value={pct(c.rate)}
      hint={`Heads whose push changed documentation only, of the heads CI ran on, ${w} (${c.docsOnlyWithCi} of ${c.headsWithCi}; ${dur(c.ciMs || null)} of CI)`}
    />
  );
}

/** How one entry of the merge order reads beside its number. */
export function mergeOrderNote(
  e: VerificationMergeOrderEntry,
  order: readonly VerificationMergeOrderEntry[],
): string {
  if (e.filesUnknown) return "files not read yet";
  if (e.advice) return e.advice;
  const before = order.filter((x) => x.after.some((a) => a.prNumber === e.prNumber));
  return before.length === 0
    ? "any time"
    : `before ${before.map((x) => `#${x.prNumber}`).join(", ")}`;
}

/**
 * The verified pull requests in the order that avoids predicted clashes (phase 4b): advice for
 * the person merging; nothing merges by itself.
 */
function MergeOrderRow({ order }: { order: VerificationMergeOrderEntry[] }) {
  return (
    <Row label="Merge order">
      <ol className="list-decimal space-y-0.5 pl-5" data-testid="verification-merge-order">
        {order.map((e) => (
          <li key={e.prNumber}>
            #{e.prNumber}
            <span className="text-muted-foreground">
              {" "}
              at {e.headSha.slice(0, 7)}: {mergeOrderNote(e, order)}
            </span>
          </li>
        ))}
      </ol>
      <div className="text-muted-foreground">
        Verified pull requests, those that share nothing first. Advice only: nothing merges by
        itself.
      </div>
    </Row>
  );
}

/** One project's 3b rows, under its 3a rows. */
export function ProjectRows3b({ view, days }: { view: VerificationProjectView; days: number }) {
  const { confirmFinding } = useVerificationActions();
  const [deciding, setDeciding] = useState<CandidateDecision | null>(null);
  const [tools, setTools] = useState(false);
  const w = `over the last ${days} days`;
  const classes = view.classes;
  const out = view.outside;
  return (
    <>
      <Row label="Waiting">
        <span data-testid="verification-waiting">{waitingText(view.waiting)}</span>
        {Object.keys(view.waiting.approvals.byClass).length > 0 && (
          <div className="text-muted-foreground">
            Approvals by command:{" "}
            {Object.entries(view.waiting.approvals.byClass)
              .map(([cls, r]) => `${words(cls)} ${r?.count} (${dur(r?.totalMs ?? null)})`)
              .join(" · ")}
          </div>
        )}
      </Row>
      <Row label="Process">
        {view.process.length === 0 ? (
          "–"
        ) : (
          <span data-testid="verification-process">
            {view.process
              .map((p) => `${words(p.cause)} ${p.count} (${dur(p.waitedMs)})`)
              .join(" · ")}
          </span>
        )}
        <div className="flex flex-wrap gap-x-4 text-muted-foreground">
          <CaughtFigure c={view.caughtBefore} w={w} />
          <DocsFigure c={view.ciDocsOnly} w={w} />
        </div>
      </Row>
      {classes.length > 0 && (
        <Row label="Classes">
          <table className="w-full tabular-nums" data-testid="verification-classes">
            <tbody>
              {classes.map((c) => (
                <tr key={c.changeClass} className="border-b border-border/40">
                  <td className="py-0.5 pr-2">{words(c.changeClass)}</td>
                  <td className="pr-2">{plural(c.finishedPrs, "PR")}</td>
                  <td className="pr-2">{pct(c.firstPassRate)} first pass</td>
                  <td className="pr-2">{usd(c.costPerVerifiedUsd)} per verified</td>
                  <td>
                    {c.escapes} of {c.verifiedMerges} escaped
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Row>
      )}
      <ReviewerRow projectId={view.projectId} />
      <LocalTestsRow projectId={view.projectId} />
      {(view.origins.length > 0 || view.factoryWithoutHead > 0) && (
        <Row label="Factory vs verification">
          {view.origins.length > 0 && (
            <span data-testid="verification-origins">{originsText(view.origins)}</span>
          )}
          {view.factoryWithoutHead > 0 && (
            <div className="text-muted-foreground">
              {plural(view.factoryWithoutHead, "factory item")} with a pull request whose head isn't
              known yet: no run until it is.
            </div>
          )}
        </Row>
      )}
      <Row label="Outside review">
        <div className="space-y-1" data-testid="verification-outside">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {out.confirmed.length === 0
                ? "No tool confirmed."
                : `Confirmed: ${out.confirmed.join(", ")}`}
            </span>
            <Button size="xs" variant="ghost" onClick={() => setTools(true)}>
              Confirm tools…
            </Button>
          </div>
          {out.tools.map((t) => (
            <div key={t.tool} className="text-muted-foreground">
              {t.tool}: {plural(t.findings, "finding")} · {t.open} open · {t.addressed} addressed ·{" "}
              {t.possiblyAddressed} possibly addressed · {t.dismissed} dismissed
            </div>
          ))}
          {out.possiblyAddressed.length > 0 && (
            <ul className="space-y-1">
              {out.possiblyAddressed.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    #{f.prNumber} {f.tool}
                    {f.path ? ` ${f.path}` : ""}: possibly addressed
                  </span>
                  <span className="max-w-md truncate text-muted-foreground" title={f.text}>
                    {f.text}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={confirmFinding.isPending}
                    onClick={() => confirmFinding.mutate(f.id)}
                  >
                    Confirm addressed
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Row>
      {view.mergeOrder.length > 0 && <MergeOrderRow order={view.mergeOrder} />}
      {view.escapeCandidates.length > 0 && (
        <Row label="Fix-forward">
          <ul className="space-y-1" data-testid="verification-candidates">
            {view.escapeCandidates.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2">
                <span title={e.note}>
                  #{e.ref} says it fixes #{e.prNumber}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setDeciding({ escape: e, decision: "confirm" })}
                >
                  Confirm…
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setDeciding({ escape: e, decision: "dismiss" })}
                >
                  Dismiss…
                </Button>
              </li>
            ))}
          </ul>
        </Row>
      )}
      <CandidateDialog pending={deciding} onClose={() => setDeciding(null)} />
      <ToolsDialog projectId={view.projectId} open={tools} onClose={() => setTools(false)} />
    </>
  );
}
