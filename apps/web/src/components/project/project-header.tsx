import { isFactoryMode, type Project } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { TabLink, TabNav } from "@/components/common/tab-nav";
import { MobileNavButton } from "@/components/shell/mobile-nav";
import { ProjectTile } from "@/components/shell/sidebar/project-group";
import { Button } from "@/components/ui/button";
import { useSnapshotData } from "@/lib/queries";
import { ProjectModeMenu } from "./mode-menu";

/** The sections of a project, in the order of its tabs. */
export type ProjectSection =
  | "factory"
  | "sessions"
  | "pm"
  | "automations"
  | "github"
  | "instructions"
  | "settings";

/** Where the folder's code lives, and whether it lost its GitHub remote. */
function Origin({ project }: { project: Project }) {
  if (project.kind !== "github") return <span className="truncate">On this computer</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-testid="project-github-repo">
      <span className="truncate">
        {project.github.owner}/{project.github.repo}
      </span>
      {project.remoteWarning && (
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          search={{ tab: "github" }}
          title="The folder no longer has this GitHub remote on origin"
          aria-label="GitHub remote missing"
          className="text-status-waiting"
        >
          <AlertTriangle className="size-3.5" />
        </Link>
      )}
    </span>
  );
}

/**
 * The top of every page of a project: what project it is, how it works (its mode), and a tab for
 * each of its sections. Pages add their own `actions` before **New session**.
 */
export function ProjectHeader({
  project,
  section,
  actions,
}: {
  project: Project;
  section: ProjectSection;
  actions?: ReactNode;
}) {
  const params = { projectId: project.id };
  const factory = isFactoryMode(project.autonomyMode);
  const waiting = useSnapshotData(
    (s) =>
      s.sessions.filter(
        (x) => x.projectId === project.id && !x.archivedAt && x.status === "waiting",
      ),
    [],
  );
  const agentsWaiting = waiting.filter((s) => s.role === "agent").length;
  const pmWaiting = waiting.filter((s) => s.role === "pm").length;
  return (
    <>
      <header className="@container flex h-[var(--page-bar)] shrink-0 items-center gap-2.5 px-4 sm:px-6">
        <MobileNavButton />
        <ProjectTile project={project} className="size-6 rounded-md text-xs" />
        <h1 className="min-w-0 truncate text-base font-semibold tracking-tight">{project.name}</h1>
        <div className="hidden min-w-0 truncate text-[13px] text-muted-foreground @[44rem]:block">
          <Origin project={project} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {actions}
          <ProjectModeMenu project={project} />
          <Button size="sm" asChild>
            <Link to="/projects/$projectId/new" params={params} aria-label="New session">
              <Plus /> <span className="hidden @[34rem]:inline">New session</span>
            </Link>
          </Button>
        </div>
      </header>
      <TabNav label={`${project.name} sections`}>
        {factory && (
          <TabLink
            link={{ to: "/projects/$projectId", params, search: {} }}
            active={section === "factory"}
          >
            Factory
          </TabLink>
        )}
        <TabLink
          link={{
            to: "/projects/$projectId",
            params,
            search: factory ? { tab: "sessions" } : {},
          }}
          active={section === "sessions"}
          count={agentsWaiting}
        >
          Sessions
        </TabLink>
        <TabLink
          link={{ to: "/projects/$projectId/pm", params }}
          active={section === "pm"}
          count={pmWaiting}
        >
          Project manager
        </TabLink>
        <TabLink
          link={{ to: "/projects/$projectId/automations", params }}
          active={section === "automations"}
        >
          Automations
        </TabLink>
        <TabLink
          link={{ to: "/projects/$projectId", params, search: { tab: "github" } }}
          active={section === "github"}
        >
          {project.kind === "local" && factory ? "Work" : "GitHub"}
        </TabLink>
        <TabLink
          link={{ to: "/projects/$projectId/memory", params }}
          active={section === "instructions"}
        >
          Instructions
        </TabLink>
        <TabLink
          link={{ to: "/projects/$projectId", params, search: { tab: "settings" } }}
          active={section === "settings"}
        >
          Settings
        </TabLink>
      </TabNav>
    </>
  );
}

/** The bar under the tabs where a section has several views (left) or actions (right). */
export function SectionBar({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-13 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">
      {children}
      {actions && (
        <div className="-ml-1.5 flex flex-wrap items-center max-sm:[&>*]:px-1.5 sm:ml-auto sm:gap-1.5">
          {actions}
        </div>
      )}
    </div>
  );
}
