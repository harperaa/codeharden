import { type InboxItemKind, isFactoryMode, type Project, type Session } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { listRow, rowList, SectionHeading } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { MODE_LABEL } from "@/components/factory/meta";
import { SessionLine } from "@/components/project/session-list";
import { ProjectTile, projectActivity } from "@/components/shell/sidebar/project-group";
import { useUpcomingRuns } from "@/lib/automations";
import { ago, isActive, until } from "@/lib/format";
import { groupInbox } from "@/lib/inbox";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui";

/** What an inbox item asks of you, in a word or two. */
const ASK: Record<InboxItemKind, string> = {
  approval: "Approve",
  question: "Answer",
  conflict: "Decide",
  spec_approval: "Approve the spec",
  setup_change: "Review the setup",
  pr_review: "Review",
  spot_check: "Spot-check",
  run_failed: "Failed",
  cleanup_failed: "Clean-up failed",
  storage_blocked: "Free up space",
  triage: "Decide",
  automation_result: "Read",
  message: "Read",
};

const SHOWN = 4;
const more =
  "rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

type NameOf = (projectId: string | null) => string | undefined;

function NeedsYou({ name }: { name: NameOf }) {
  const { data } = useSnapshot();
  const inbox = data?.inbox ?? [];
  // The inbox lists duplicate work in its own cards, ahead of the groups.
  const items = [
    ...inbox.filter((i) => i.status === "open" && i.kind === "conflict"),
    ...groupInbox(inbox).flatMap((g) => g.items),
  ];
  if (items.length === 0) return null;
  return (
    <section aria-label="Needs you">
      <SectionHeading
        count={items.length}
        attention
        action={
          <Link to="/inbox" className={more}>
            Open inbox
          </Link>
        }
      >
        Needs you
      </SectionHeading>
      <ul className={rowList}>
        {items.slice(0, SHOWN).map((item) => (
          <li key={item.id}>
            <Link to="/inbox" search={{ item: item.id }} className={listRow}>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[name(item.projectId), ago(item.createdAt)].filter(Boolean).join(", ")}
                </span>
              </span>
              <span className="shrink-0 font-medium text-status-waiting">{ASK[item.kind]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Working({ sessions, name }: { sessions: Session[]; name: NameOf }) {
  const next = useUpcomingRuns().data?.find((r) => !r.skipped && r.projectId);
  const running = sessions
    .filter((s) => isActive(s.status) && s.status !== "waiting")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (running.length === 0 && !next) return null;
  return (
    <section aria-label="Working now">
      <SectionHeading
        count={running.length}
        action={
          next && (
            <Link
              to="/projects/$projectId/automations/$automationId"
              params={{ projectId: next.projectId ?? "", automationId: next.automationId }}
              className={cn(more, "truncate")}
            >
              Next: {next.name}, {until(next.at)}
            </Link>
          )
        }
      >
        Working now
      </SectionHeading>
      {running.length > 0 ? (
        <ul className={rowList}>
          {running.slice(0, SHOWN + 2).map((s) => (
            <SessionLine key={s.id} session={s} project={name(s.projectId)} />
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">No agents are working right now.</p>
      )}
    </section>
  );
}

/** The last few sessions that finished, to look over what they did. */
function Finished({ sessions, name }: { sessions: Session[]; name: NameOf }) {
  const done = sessions
    .filter((s) => s.status === "completed")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 3);
  if (done.length === 0) return null;
  return (
    <section aria-label="Finished lately">
      <SectionHeading>Finished lately</SectionHeading>
      <ul className={rowList}>
        {done.map((s) => (
          <SessionLine key={s.id} session={s} project={name(s.projectId)} />
        ))}
      </ul>
    </section>
  );
}

/** What waits on you in a project and what works, as in the sidebar; "Quiet" when nothing does. */
function ProjectState({ sessions }: { sessions: Session[] }) {
  const { waiting, running } = projectActivity(sessions);
  if (waiting + running === 0) return "Quiet";
  return (
    <span className="flex items-center gap-3 tabular-nums">
      {waiting > 0 && (
        <span className="flex items-center gap-1.5">
          <StatusDot tone="waiting" /> {waiting} waiting
        </span>
      )}
      {running > 0 && (
        <span className="flex items-center gap-1.5">
          <StatusDot tone="running" /> {running} working
        </span>
      )}
    </span>
  );
}

function Projects({ projects, sessions }: { projects: Project[]; sessions: Session[] }) {
  return (
    <section aria-label="Projects">
      <SectionHeading
        action={
          <button
            type="button"
            className={more}
            onClick={() => useUiStore.getState().setAddProjectOpen(true)}
          >
            Add project
          </button>
        }
      >
        Projects
      </SectionHeading>
      <ul className={rowList}>
        {projects.map((p) => (
          <li key={p.id}>
            <Link to="/projects/$projectId" params={{ projectId: p.id }} className={listRow}>
              <ProjectTile project={p} className="size-6 rounded-md text-xs" />
              <span className="min-w-0 flex-1 truncate font-medium">
                {p.name}
                {isFactoryMode(p.autonomyMode) && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {MODE_LABEL[p.autonomyMode]}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                <ProjectState sessions={sessions.filter((s) => s.projectId === p.id)} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where everything stands: what waits on you, what is running, and the projects to go into. */
export function CatchUp() {
  const { data } = useSnapshot();
  if (!data) return null;
  const names = new Map(data.projects.map((p) => [p.id, p.name]));
  const name: NameOf = (id) => (id ? names.get(id) : undefined);
  const agents = data.sessions.filter((s) => s.role === "agent" && !s.archivedAt);
  return (
    <div className="mx-auto w-full max-w-[46rem] space-y-9 px-5 sm:px-8">
      <NeedsYou name={name} />
      <Working sessions={agents} name={name} />
      <Finished sessions={agents} name={name} />
      <Projects projects={data.projects} sessions={data.sessions} />
    </div>
  );
}
