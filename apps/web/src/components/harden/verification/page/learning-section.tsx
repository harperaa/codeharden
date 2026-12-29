import type {
  VerificationLessonEffect,
  VerificationLessonView,
  VerificationProposal,
} from "@codeden/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IncomingChecks } from "./incoming-checks";
import { useLearning } from "./use-learning";
import { dur, words } from "./use-verification";

/**
 * A project's lessons and proposals on the Verification page (`docs/codeharden-verification-page.md`,
 * "Lessons and proposals"): which lessons reach briefs and what each did to its cause, the
 * factory's lessons with the "no effect" flag, open proposals with File issue and Dismiss, and the
 * corrections by cause. Loaded only when the block is open.
 */

const per10 = (v: number | null) => (v === null ? "–" : v.toFixed(1));

function effectText(e: VerificationLessonEffect): string {
  const figures = `${per10(e.before.per10)} → ${per10(e.after.per10)} per 10 runs`;
  switch (e.verdict) {
    case "reduces":
      return `reduces its cause (${figures})`;
    case "no_effect":
      return `no effect (${figures})`;
    case "too_early":
      return `too early to tell (${e.after.runs} runs since)`;
    default:
      return "not measurable (too few failures before)";
  }
}

function lessonState(l: VerificationLessonView): string {
  if (l.inBriefs) return "in briefs";
  if (l.lesson.state === "listed") {
    // Carried over by Start a new record: code never promotes it; a person decides.
    if (l.lesson.importedFrom !== null) return "listed, carried over: not promoted automatically";
    return l.briefsFrom
      ? `listed, enters briefs ${new Date(l.briefsFrom).toLocaleString()}`
      : "listed";
  }
  // In briefs by its state, but not carried now (learning is off, or five newer lessons are).
  if (l.lesson.state === "in_briefs" || l.lesson.state === "restored") {
    return `${words(l.lesson.state)}, not carried now`;
  }
  return words(l.lesson.state);
}

function proposalFigures(p: VerificationProposal): string {
  const parts = [`${p.count} time${p.count === 1 ? "" : "s"}`];
  if (p.lostMs !== null) parts.push(`${dur(p.lostMs)} lost`);
  if (p.figures) parts.push(`${per10(p.figures.before)} → ${per10(p.figures.after)} per 10 runs`);
  return parts.join(", ");
}

const Muted = ({ children }: { children: React.ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

export function LearningSection({ projectId }: { projectId: string }) {
  const { query, lesson, proposal, decision } = useLearning(projectId);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  if (query.isPending) return <Muted>Loading lessons…</Muted>;
  if (query.isError) return <Muted>Lessons couldn't be loaded: {query.error.message}</Muted>;
  const v = query.data;
  const busy = lesson.isPending || proposal.isPending;
  const open = v.proposals.filter((p) => p.state === "open" || p.state === "filed");
  return (
    <div className="space-y-2" data-testid="verification-learning">
      {!v.learnFromReviews && (
        <p className="text-muted-foreground">
          Learn from reviews is off for this project: no lesson reaches any brief.
        </p>
      )}
      {v.lessons.length === 0 && v.factoryLessons.length === 0 ? (
        <Muted>No lessons recorded.</Muted>
      ) : (
        <ul className="space-y-1">
          {v.lessons.map((l) => (
            <li key={l.lesson.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words">{l.lesson.text}</span>
              <Muted>
                {words(l.lesson.cause ?? "")} · {lessonState(l)}
                {l.effect ? ` · ${effectText(l.effect)}` : ""}
              </Muted>
              {["listed", "in_briefs", "restored"].includes(l.lesson.state) && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => lesson.mutate({ id: l.lesson.id, action: "retire" })}
                >
                  Retire
                </Button>
              )}
              {l.lesson.state === "retired" && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => lesson.mutate({ id: l.lesson.id, action: "restore" })}
                >
                  Restore
                </Button>
              )}
            </li>
          ))}
          {v.factoryLessons.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words">{f.text}</span>
              <Muted>
                factory · recorded {f.times} time{f.times === 1 ? "" : "s"}
                {f.noEffect ? " · no effect: recorded again after it entered briefs" : ""}
              </Muted>
              {f.noEffect && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => lesson.mutate({ id: f.id, action: "forget" })}
                >
                  Forget
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open.length > 0 && (
        <ul className="space-y-1" data-testid="verification-proposals">
          {open.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{p.title}</span>
              <Muted>{proposalFigures(p)}</Muted>
              {p.state === "filed" ? (
                <Muted>filed as #{p.issue}</Muted>
              ) : dismissing === p.id ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    proposal.mutate(
                      { id: p.id, action: "dismiss", reason: why.trim() },
                      { onSuccess: () => setDismissing(null) },
                    );
                  }}
                >
                  <Input
                    aria-label="Why it is dismissed"
                    className="h-6 w-56 text-xs"
                    value={why}
                    maxLength={500}
                    onChange={(e) => setWhy(e.target.value)}
                  />
                  <Button size="xs" type="submit" disabled={busy || why.trim() === ""}>
                    Dismiss
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    type="button"
                    onClick={() => setDismissing(null)}
                  >
                    Cancel
                  </Button>
                </form>
              ) : (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => proposal.mutate({ id: p.id, action: "file" })}
                  >
                    File issue
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setWhy("");
                      setDismissing(p.id);
                    }}
                  >
                    Dismiss…
                  </Button>
                </>
              )}
              <details className="w-full" data-testid="proposal-text">
                <summary className="cursor-pointer text-muted-foreground text-xs">
                  {p.state === "filed" ? "Issue text" : "Issue text File issue would open"}
                </summary>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border p-2 text-xs">
                  {p.text}
                </pre>
              </details>
            </li>
          ))}
        </ul>
      )}
      <IncomingChecks checks={v.sharedChecks} decide={decision} />
      {v.corrections.length > 0 && (
        <p>
          <Muted>Corrections, 30 days: </Muted>
          {v.corrections.map((c) => `${words(c.cause)} ${c.count}`).join(" · ")}
        </p>
      )}
    </div>
  );
}
