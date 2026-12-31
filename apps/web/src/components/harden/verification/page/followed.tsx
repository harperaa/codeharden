import type {
  VerificationNightly,
  VerificationPrHead,
  VerificationProjectView,
  VerificationReleaseView,
  VerificationSyncView,
} from "@codeden/contracts";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  CheckLines,
  checkLines,
  checksSummary,
  countsSummary,
  JobLink,
  TrackStateText,
} from "./checks-list";
import { Row } from "./project-block";

/**
 * What a project's block shows of the work verification only follows
 * (`docs/codeharden-verification-page.md`, "Releases, nightly runs and syncs"): releases step by
 * step, nightly end-to-end runs, and upstream syncs. Nothing here starts, merges or publishes.
 */

const RELEASES_SHOWN = 3;
const SYNCS_SHOWN = 5;
const PRS_SHOWN = 5;

const RELEASE_STATE: Record<VerificationReleaseView["state"], { text: string; tone: string }> = {
  running: { text: "running", tone: "text-status-running" },
  passed: { text: "passed", tone: "text-status-done" },
  failed: { text: "failed", tone: "text-status-failed" },
  partly_published: { text: "partly published", tone: "text-status-failed" },
  incomplete: { text: "incomplete", tone: "text-status-waiting" },
};

const SYNC_STATE: Record<VerificationSyncView["state"], { text: string; tone: string }> = {
  running: { text: "running", tone: "text-status-running" },
  failed: { text: "failed", tone: "text-status-failed" },
  needs_you: { text: "needs you", tone: "text-status-failed" },
  on_hold: { text: "on hold", tone: "text-status-waiting" },
  merged: { text: "merged", tone: "text-status-done" },
  closed: { text: "closed", tone: "text-muted-foreground" },
};

/** A line that opens to its detail. */
function Folding({
  label,
  line,
  children,
}: {
  /** What the button opens, for screen readers. */
  label: string;
  line: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
          {label}
        </button>
        {line}
      </div>
      {open && <div className="space-y-2 py-1 pl-4">{children}</div>}
    </>
  );
}

function releaseText(r: VerificationReleaseView): string {
  const { text } = RELEASE_STATE[r.state];
  if (r.state === "failed" && r.failedStep) return `failed at ${r.failedStep}`;
  if (r.state === "partly_published" && r.failedStep) {
    const absent = r.steps.find((s) => s.label === r.failedStep)?.state === "missing";
    return `${text}: ${r.failedStep} ${absent ? "is missing" : "failed"}`;
  }
  if (r.state === "running") {
    return r.steps.some((s) => s.state === "waiting") ? "waits for approval on GitHub" : text;
  }
  if (r.state !== "incomplete") return text;
  const left = (state: "missing" | "skipped") => {
    const names = r.steps.filter((s) => s.state === state && s.group !== "other");
    if (names.length === 0) return [];
    const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
    const shown = names.slice(0, 3).map((s) => s.label);
    return [`${shown.join(", ")}${more} ${state}`];
  };
  const why = [...left("missing"), ...left("skipped")].join("; ");
  return why ? `${text}: ${why}` : text;
}

/** The release's dry run: what it tried out, apart from how the release itself stands. */
function Rehearsal({ of }: { of: NonNullable<VerificationReleaseView["rehearsal"]> }) {
  return (
    <p className="flex flex-wrap gap-x-2" data-testid="verification-release-rehearsal">
      <span>Rehearsal (dry run)</span>
      <TrackStateText state={of.state} />
      <span className="text-muted-foreground" title={new Date(of.startedAt).toLocaleString()}>
        {ago(of.startedAt)}
        {of.startedBy && `, started by ${of.startedBy}`}
      </span>
      {of.url && <JobLink url={of.url}>Open run</JobLink>}
    </p>
  );
}

function Release({ r }: { r: VerificationReleaseView }) {
  const who = r.startedBy.login ?? "someone";
  const how = r.startedBy.how === "workflow" ? "with the release workflow" : "from a terminal";
  return (
    <li data-testid="verification-release">
      <Folding
        label={r.tag}
        line={
          <>
            <span className={RELEASE_STATE[r.state].tone}>{releaseText(r)}</span>
            {r.needsYou && <span className="font-medium text-status-failed">needs you</span>}
            <span className="text-muted-foreground" title={new Date(r.taggedAt).toLocaleString()}>
              {ago(r.taggedAt)}
            </span>
            {r.url && <JobLink url={r.url}>Open release</JobLink>}
          </>
        }
      >
        <p className="text-muted-foreground">
          Commit {r.commit.slice(0, 7)}
          {r.codeCommit && `, releasing ${r.codeCommit.slice(0, 7)}`}. Started by {who} {how}.
          {r.supersededBy && ` ${r.supersededBy} is out since, so nothing here waits for you.`}
        </p>
        {r.url && r.rehearsal && <Rehearsal of={r.rehearsal} />}
        <CheckLines
          lines={r.steps.map((s) => ({ ...s, key: s.id, name: s.label }))}
          testId="verification-release-steps"
        />
        {r.checks && r.checks.checks.length > 0 && (
          <div className="space-y-1">
            <p className="font-medium">
              Every check on its commit{" "}
              <span className="font-normal text-muted-foreground">
                {checksSummary(r.checks.checks)}
              </span>
            </p>
            <CheckLines lines={checkLines(r.checks.checks)} testId="verification-release-checks" />
          </div>
        )}
      </Folding>
      {/* Until the release is on GitHub, its rehearsal is news; after that, a detail. */}
      {!r.url && r.rehearsal && (
        <div className="pl-4">
          <Rehearsal of={r.rehearsal} />
        </div>
      )}
      {r.todo && <p className="pl-4 text-muted-foreground">{r.todo}</p>}
    </li>
  );
}

function Releases({
  releases,
  readAt,
}: {
  releases: VerificationReleaseView[];
  readAt: string | null;
}) {
  const [all, setAll] = useState(false);
  // One that waits for you is never behind "Show more".
  const shown = releases.filter((r, i) => all || i < RELEASES_SHOWN || r.needsYou);
  return (
    <Row label="Releases">
      <ul className="space-y-1" data-testid="verification-releases">
        {shown.map((r) => (
          <Release key={r.tag} r={r} />
        ))}
      </ul>
      {shown.length < releases.length && (
        <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
          Show {releases.length - shown.length} more
        </Button>
      )}
      <p
        className="text-muted-foreground"
        data-testid="verification-releases-read"
        title={readAt ? new Date(readAt).toLocaleString() : undefined}
      >
        {readAt
          ? `Read from GitHub and npm ${ago(readAt)}.`
          : "Not read since the app started: this is what was last recorded."}
      </p>
    </Row>
  );
}

function Nightlies({ nightlies }: { nightlies: VerificationNightly[] }) {
  const [last, ...before] = nightlies;
  if (!last) return null;
  const run = (n: VerificationNightly) => (
    <>
      <TrackStateText state={n.state} />
      <span className="text-muted-foreground" title={new Date(n.startedAt).toLocaleString()}>
        {ago(n.startedAt)} on {n.headSha.slice(0, 7)}
        {n.startedBy && `, started by ${n.startedBy}`}
      </span>
      {n.url && <JobLink url={n.url}>Open run</JobLink>}
    </>
  );
  return (
    <Row label="Nightly tests">
      <div data-testid="verification-nightlies">
        <Folding label="Last run" line={run(last)}>
          <CheckLines
            lines={last.jobs.map((j, i) => ({ ...j, key: `${i}:${j.name}` }))}
            testId="verification-nightly-jobs"
          />
          {before.length > 0 && (
            <ul className="space-y-0.5">
              {before.map((n) => (
                <li key={n.runId} className="flex flex-wrap gap-x-2">
                  {run(n)}
                </li>
              ))}
            </ul>
          )}
        </Folding>
      </div>
    </Row>
  );
}

function Syncs({ syncs }: { syncs: VerificationSyncView[] }) {
  const [all, setAll] = useState(false);
  const ended = (s: VerificationSyncView) => s.state === "merged" || s.state === "closed";
  const shown = syncs.filter((s, i) => all || i < SYNCS_SHOWN || !ended(s));
  return (
    <Row label="Upstream syncs">
      <ul className="space-y-1" data-testid="verification-syncs">
        {shown.map((s) => (
          <li key={s.prNumber} data-testid="verification-sync">
            <Folding
              label={`#${s.prNumber}`}
              line={
                <>
                  <span className={SYNC_STATE[s.state].tone}>{SYNC_STATE[s.state].text}</span>
                  <span className="min-w-0 break-words">{s.title}</span>
                  {!ended(s) && <span className="text-muted-foreground">{s.stage}</span>}
                  <JobLink url={s.url}>Open PR</JobLink>
                </>
              }
            >
              <p className="text-muted-foreground">
                Followed only: its own rules and the owner decide its merge.
              </p>
              <ul>
                {s.reviews.map((r) => (
                  <li key={`${r.name}:${r.at}:${r.verdict}`}>
                    <JobLink url={r.url}>{r.name}</JobLink>: {r.verdict}
                    {r.at && <span className="text-muted-foreground"> {ago(r.at)}</span>}
                  </li>
                ))}
              </ul>
              {s.checks ? (
                <>
                  <p className="text-muted-foreground">{checksSummary(s.checks.checks)}</p>
                  <CheckLines
                    lines={checkLines(s.checks.checks)}
                    testId="verification-sync-checks"
                  />
                </>
              ) : (
                <p className="text-muted-foreground">Its checks haven't been read.</p>
              )}
            </Folding>
          </li>
        ))}
      </ul>
      {shown.length < syncs.length && (
        <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
          Show {syncs.length - shown.length} more
        </Button>
      )}
    </Row>
  );
}

/** Each pull request's checks in one line; its number opens the whole list. */
function PrHeads({ prs, onOpen }: { prs: VerificationPrHead[]; onOpen: (n: number) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? prs : prs.slice(0, PRS_SHOWN);
  return (
    <Row label="PR checks">
      <ul className="space-y-1" data-testid="verification-prs">
        {shown.map((p) => (
          <li key={p.prNumber} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <button
              type="button"
              className="font-medium hover:underline"
              aria-label={`Every check of #${p.prNumber}`}
              onClick={() => onOpen(p.prNumber)}
            >
              #{p.prNumber}
            </button>
            {p.state !== "open" && <span className="text-muted-foreground">{p.state}</span>}
            <span className="min-w-0 break-words">{p.title}</span>
            <span className={cn((p.counts.failed ?? 0) > 0 && "text-status-failed")}>
              {countsSummary(p.counts)}
            </span>
            {p.ciPassed && <span className="text-status-done">CI passed</span>}
            {p.ciPassed === false && (
              <span className="text-status-waiting">a CI check it needs hasn't passed</span>
            )}
          </li>
        ))}
      </ul>
      {shown.length < prs.length && (
        <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
          Show {prs.length - shown.length} more
        </Button>
      )}
    </Row>
  );
}

/**
 * The project's pull requests' checks, releases, nightly runs and syncs; nothing for a project
 * that has none. `onOpenPr` opens a pull request's checks and runs.
 */
export function FollowedRows({
  view,
  onOpenPr,
}: {
  view: VerificationProjectView;
  onOpenPr: (prNumber: number) => void;
}) {
  const { releases, nightlies, syncs, prs } = view;
  if (releases.length + nightlies.length + syncs.length + prs.length === 0) return null;
  return (
    <>
      {!view.active && (
        <p className="text-xs text-status-waiting" role="status">
          Verification isn't in effect here, so checks, releases, nightly runs and syncs aren't
          followed: this is what was last read.
        </p>
      )}
      {prs.length > 0 && <PrHeads prs={prs} onOpen={onOpenPr} />}
      {releases.length > 0 && <Releases releases={releases} readAt={view.releasesReadAt} />}
      <Nightlies nightlies={nightlies} />
      {syncs.length > 0 && <Syncs syncs={syncs} />}
    </>
  );
}
