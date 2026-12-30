import type { FactoryStatus, ScoutStatus } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { InfoHint } from "@/components/common/info-hint";
import { StatusDot } from "@/components/common/status-dot";
import { heldReason } from "@/components/factory-view/held-issues";
import { plural } from "@/lib/format";
import { HeldFollowUps } from "./held-follow-ups";
import { AREA_LABEL, REVIEW_AREAS_HELP, ROUND_HELP, SCOUT_HELP } from "./meta";

/** What the scout is doing now, in a word or two. */
function scoutPhase(scout: ScoutStatus, scheduled: boolean): string {
  switch (scout.phase) {
    case "planning":
      return "planning";
    case "reviewing":
      return "reviewing the app";
    case "filing":
      return "filing issues";
    default:
      return !scheduled ? "on demand" : scout.nextRoundAt ? "resting" : "waiting for a round";
  }
}

/** The dark factory's scout: its round, and one line per review area while it looks. */
function Scout({ scout, scheduled }: { scout: ScoutStatus; scheduled: boolean }) {
  const phase = scoutPhase(scout, scheduled);
  return (
    <div className="space-y-1" data-testid="pipeline-scout">
      <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
        <InfoHint label="Scout" term="Scout">
          {SCOUT_HELP}
        </InfoHint>
        {scout.sessionId ? (
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId: scout.sessionId }}
            className="text-foreground underline-offset-2 hover:underline"
            title="Open the scout's session"
          >
            {phase}
          </Link>
        ) : (
          <span>{phase}</span>
        )}
        {scout.rounds > 0 && (
          <InfoHint label="rounds" term={`round ${scout.rounds}`}>
            {ROUND_HELP}
          </InfoHint>
        )}
      </p>
      {scout.lenses.length > 0 && (
        <ul
          className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs"
          data-testid="scout-areas"
        >
          {scout.lenses.map((l) => {
            const state = l.reported ? "reported" : "reviewing";
            return (
              <li key={l.area}>
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: l.sessionId }}
                  className="inline-flex min-h-6 items-center gap-1.5 text-muted-foreground hover:text-foreground pointer-coarse:min-h-10"
                  title={`${AREA_LABEL[l.area]} review: ${state}`}
                  aria-label={`${AREA_LABEL[l.area]} review: ${state}. Open its session`}
                >
                  <StatusDot
                    tone={l.active ? "running" : l.reported ? "done" : "idle"}
                    className="size-1.5 [&>span]:size-1.5"
                  />
                  {AREA_LABEL[l.area]}
                </Link>
              </li>
            );
          })}
          <li className="flex">
            <InfoHint label="review areas">{REVIEW_AREAS_HELP}</InfoHint>
          </li>
        </ul>
      )}
      {(scout.phase === "filing" || scout.filed > 0) && (
        <p className="text-xs text-muted-foreground">{scout.filed} filed this round</p>
      )}
    </div>
  );
}

/**
 * What stands behind the intake station: the scout in a dark factory, and the issues that are not
 * being worked on (held back, or opened by someone who isn't trusted yet).
 */
export function IntakeNotes({ f }: { f: FactoryStatus }) {
  const scout = f.mode === "dark_factory" ? f.scout : null;
  const [ignored, held, followUps] = [f.ignored.length, f.held.length, scout?.heldFollowUps ?? []];
  return (
    <div className="mt-2 space-y-2">
      {scout && <Scout scout={scout} scheduled={f.tuning.minBacklog > 0} />}
      {(ignored > 0 || held > 0 || followUps.length > 0) && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {ignored > 0 && (
            <span
              className="text-status-waiting"
              title="Issues from authors who aren't trusted are ignored until you let them in"
            >
              {ignored} ignored
            </span>
          )}
          {held > 0 && (
            <span
              title={f.held.map((h) => `Held #${h.issue.number}: ${heldReason(h)}`).join("\n")}
              data-testid="pipeline-held"
            >
              {plural(held, "issue")} held
            </span>
          )}
          <HeldFollowUps projectId={f.projectId} held={followUps} className="text-xs" />
        </div>
      )}
    </div>
  );
}
