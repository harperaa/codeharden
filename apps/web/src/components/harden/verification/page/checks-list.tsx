import type { VerificationTrackedCheck, VerificationTrackState } from "@codeden/contracts";
import { cn } from "@/lib/utils";
import { dur, useVerificationPrChecks } from "./use-verification";

/**
 * Checks as GitHub reports them (`docs/codeharden-verification-page.md`, "Every check on a
 * head"): each with its state in words, why it was skipped or is missing, its time and its job.
 */

const STATE: Record<VerificationTrackState, { text: string; tone: string }> = {
  passed: { text: "passed", tone: "text-status-done" },
  failed: { text: "failed", tone: "text-status-failed" },
  cancelled: { text: "cancelled", tone: "text-status-failed" },
  missing: { text: "missing", tone: "text-status-waiting" },
  waiting: { text: "waiting", tone: "text-status-waiting" },
  running: { text: "running", tone: "text-status-running" },
  queued: { text: "queued", tone: "text-muted-foreground" },
  skipped: { text: "skipped", tone: "text-muted-foreground" },
  not_recorded: { text: "not recorded", tone: "text-muted-foreground" },
};

export function TrackStateText({ state }: { state: VerificationTrackState }) {
  return <span className={cn("whitespace-nowrap", STATE[state].tone)}>{STATE[state].text}</span>;
}

/** How long it took; empty while it goes on or when GitHub gave no times. */
function took(c: { startedAt: string | null; finishedAt: string | null }): string {
  if (!c.startedAt || !c.finishedAt) return "";
  const ms = Date.parse(c.finishedAt) - Date.parse(c.startedAt);
  return ms > 0 ? dur(ms) : "";
}

/** A link to GitHub, or the plain text when there is none (or the address isn't a web page). */
export function JobLink({ url, children }: { url: string | null; children: React.ReactNode }) {
  if (!url?.startsWith("https://")) return <>{children}</>;
  return (
    <a className="text-primary hover:underline" href={url} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export interface CheckLine
  extends Pick<
    VerificationTrackedCheck,
    "state" | "why" | "url" | "startedAt" | "finishedAt" | "attempt"
  > {
  key: string;
  name: string;
}

/** One line per check or step; on a narrow screen its reason goes on a line of its own below. */
export function CheckLines({ lines, testId }: { lines: CheckLine[]; testId: string }) {
  return (
    <table className="w-full text-xs max-sm:block" data-testid={testId}>
      <tbody className="max-sm:block">
        {lines.map((l) => {
          const finished = l.finishedAt ? new Date(l.finishedAt).toLocaleString() : undefined;
          return (
            <tr
              key={l.key}
              className="border-b border-border/40 align-top max-sm:flex max-sm:flex-wrap"
            >
              <td className="min-w-0 py-0.5 pr-2 break-words">
                <JobLink url={l.url}>{l.name}</JobLink>
                {l.attempt !== null && l.attempt > 1 && (
                  <span className="text-muted-foreground"> (attempt {l.attempt})</span>
                )}
              </td>
              <td className="py-0.5 pr-2">
                <TrackStateText state={l.state} />
              </td>
              <td className="py-0.5 pr-2 tabular-nums" title={finished}>
                {took(l)}
              </td>
              <td className="py-0.5 break-words text-muted-foreground empty:hidden max-sm:basis-full sm:empty:table-cell">
                {l.why}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** How many of the checks passed, and how many of each other state there are. */
export function countsSummary(counts: Partial<Record<VerificationTrackState, number>>): string {
  const states = (Object.keys(STATE) as VerificationTrackState[]).filter((s) => counts[s]);
  if (states.length === 0) return "not read yet";
  const total = states.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const rest = states.filter((s) => s !== "passed").map((s) => `${counts[s]} ${STATE[s].text}`);
  return [`${counts.passed ?? 0} of ${total} passed`, ...rest].join(" · ");
}

export function checksSummary(checks: ReadonlyArray<{ state: VerificationTrackState }>): string {
  const counts: Partial<Record<VerificationTrackState, number>> = {};
  for (const c of checks) counts[c.state] = (counts[c.state] ?? 0) + 1;
  return countsSummary(counts);
}

export const checkLines = (checks: readonly VerificationTrackedCheck[]): CheckLine[] =>
  checks.map((c, i) => ({
    ...c,
    key: `${i}:${c.group ?? ""}:${c.name}`,
    name: c.group && c.group !== c.name ? `${c.group} / ${c.name}` : c.name,
  }));

/** Every check on a pull request's head, asked from GitHub when it opens. */
export function PrChecks({ projectId, prNumber }: { projectId: string; prNumber: number }) {
  const { data, isLoading, error } = useVerificationPrChecks(projectId, prNumber);
  const checks = data?.checks;
  return (
    <section className="space-y-1 border-t border-border pt-2 text-xs">
      <h3 className="font-medium">
        Checks on GitHub{checks ? ` · ${checks.headSha.slice(0, 7)}` : ""}
      </h3>
      {isLoading && <p className="text-muted-foreground">Loading…</p>}
      {error && <p className="text-destructive">{error.message}</p>}
      {data?.problem && (
        <p className="text-status-waiting" role="status">
          GitHub couldn't be read now: {data.problem}
          {checks ? " This is the last reading." : ""}
        </p>
      )}
      {data && !checks && !data.problem && (
        <p className="text-muted-foreground">Its checks haven't been read.</p>
      )}
      {checks && (
        <>
          <p className="text-muted-foreground">{checksSummary(checks.checks)}</p>
          <CheckLines lines={checkLines(checks.checks)} testId="verification-pr-checks" />
        </>
      )}
    </section>
  );
}
