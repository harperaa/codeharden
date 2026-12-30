import type { Session, WorkSummary } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import {
  IssueBadge,
  listRow,
  PrBadge,
  ProviderMark,
  rowList,
  SectionHeading,
} from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { ageShort, statusLabel, statusTone } from "@/lib/format";
import { cn } from "@/lib/utils";

const startedBy = {
  user: "you",
  orchestrator: "the orchestrator",
  pm: "the project manager",
  automation: "an automation",
};

/** What a session is up to, in a line: its latest progress, or where it stands. */
function summary(s: Session): string {
  if (s.progress?.text && (s.status === "running" || s.status === "waiting"))
    return s.progress.text;
  if (s.status === "waiting") return "Waiting for your answer";
  if (s.status === "running") return "Working…";
  if (s.status === "starting" || s.status === "created") return "Getting its workspace ready…";
  if (s.status === "queued") return "Waiting for its turn to start";
  return s.progress?.text ?? s.branch ?? statusLabel[s.status];
}

/** One session: its state, its title, what it's doing, and when it last did something. */
export function SessionLine({ session: s, project }: { session: Session; project?: string }) {
  return (
    <li data-session-id={s.id}>
      <div className={listRow}>
        <StatusDot status={s.status} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {/* The link covers the whole row. */}
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: s.id }}
              className="min-w-0 font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {/* `relative`, so it clips the hidden status too: that would widen the page. */}
              <span className="relative block truncate">
                {s.title ?? s.purpose}
                <span className="sr-only">, {statusLabel[s.status]}</span>
              </span>
            </Link>
            {s.pr ? <PrBadge pr={s.pr} /> : s.issue ? <IssueBadge issue={s.issue} /> : null}
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {project && <>{project}, </>}
            {summary(s)}
          </p>
        </div>
        <span
          className="relative z-10 flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums"
          title={`Started by ${startedBy[s.startedBy.kind]}. Last active ${new Date(s.updatedAt).toLocaleString()}`}
        >
          <ProviderMark provider={s.provider} />
          <span className="w-8 text-right">{ageShort(s.updatedAt)}</span>
        </span>
      </div>
    </li>
  );
}

const GROUPS = [
  { id: "needs", title: "Needs you", has: (s: Session) => s.status === "waiting" },
  {
    id: "working",
    title: "Working",
    has: (s: Session) => ["running", "starting", "created", "queued"].includes(s.status),
  },
  {
    id: "stopped",
    title: "Stopped early",
    has: (s: Session) => statusTone[s.status] === "failed" || s.status === "interrupted",
  },
  { id: "done", title: "Done", has: () => true },
] as const;

/**
 * A project's sessions by what they need from you: first the ones that wait on you, then the ones
 * at work, then what stopped and what finished. `queued` is work that has no session yet.
 */
export function SessionGroups({
  sessions,
  queued,
}: {
  sessions: Session[];
  queued: WorkSummary[];
}) {
  const left = new Set(sessions);
  return (
    <div className="space-y-7" data-testid="session-groups">
      {GROUPS.map((g) => {
        const list = [...left].filter(g.has);
        for (const s of list) left.delete(s);
        const extra = g.id === "working" ? queued : [];
        if (list.length === 0 && extra.length === 0) return null;
        return (
          <section key={g.id} aria-label={g.title}>
            <SectionHeading count={list.length + extra.length} attention={g.id === "needs"}>
              {g.title}
            </SectionHeading>
            <ul className={rowList}>
              {list.map((s) => (
                <SessionLine key={s.id} session={s} />
              ))}
              {extra.map((w) => (
                <li key={w.id} className={cn(listRow, "mx-0 px-0 hover:bg-transparent")}>
                  <StatusDot tone="idle" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-muted-foreground">{w.purpose}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      Queued behind running work
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
