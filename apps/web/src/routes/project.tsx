import { isFactoryMode, type Project, tracksWork } from "@codeden/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { FolderX, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState, SectionHeading } from "@/components/common/bits";
import { Segmented } from "@/components/common/segmented";
import { FactoryPanel, type FactoryPanelView } from "@/components/factory/factory-panel";
import { ProjectMode } from "@/components/factory/project-mode";
import { LocalWork } from "@/components/github/local-work";
import { ProjectGithub } from "@/components/github/project-github";
import { DevPreviewProjectSettings } from "@/components/harden/dev-preview/project-settings";
import { SecureFoundationStatus } from "@/components/harden/secure-foundation/status";
import { ArchivedSessionsList } from "@/components/project/lists";
import { NextRuns } from "@/components/project/next-runs";
import { ProjectExecution } from "@/components/project/project-execution";
import { ProjectHeader } from "@/components/project/project-header";
import { ProjectSettings } from "@/components/project/project-settings";
import { SessionGroups } from "@/components/project/session-list";
import { Button } from "@/components/ui/button";
import { ProjectSpendCard } from "@/components/usage/project-spend-card";
import { useProjectStatus } from "@/lib/orchestration";
import { useSnapshot } from "@/lib/queries";
import { activeSessions, type SessionView, sessionCounts } from "@/lib/session-filter";
import { cn } from "@/lib/utils";

export type ProjectTab = "factory" | "sessions" | "github" | "settings";

/** The scrolling body of a project section, on the same left edge as the header and tabs. */
function Body({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
      <div className={cn("w-full max-w-7xl px-4 py-6 sm:px-6", className)}>{children}</div>
    </div>
  );
}

/** A project's sessions, with what's coming up and what it spends beside them. */
function Sessions({ project, view }: { project: Project; view: SessionView }) {
  const { data } = useSnapshot();
  const navigate = useNavigate();
  const { work } = useProjectStatus(project.id);
  if (!data) return null;
  const params = { projectId: project.id };
  const counts = sessionCounts(data, project.id);
  const active = activeSessions(data.sessions, project.id);
  const queued = work.filter((w) => w.status === "queued" && !w.sessionId);
  const tab = isFactoryMode(project.autonomyMode) ? { tab: "sessions" as const } : {};
  return (
    <Body>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">
          {(counts.archived > 0 || view === "archived") && (
            <Segmented
              label="Show"
              className="mb-5"
              value={view}
              segments={[
                { id: "active", label: "Active", count: counts.active },
                { id: "archived", label: "Archived", count: counts.archived },
              ]}
              onChange={(next) =>
                void navigate({
                  to: "/projects/$projectId",
                  params,
                  search: { ...tab, ...(next === "archived" ? { archived: true } : {}) },
                  replace: true,
                })
              }
            />
          )}
          {view === "archived" ? (
            <ArchivedSessionsList projectId={project.id} />
          ) : active.length > 0 || queued.length > 0 ? (
            <SessionGroups sessions={active} queued={queued} />
          ) : (
            <div data-testid="sessions-empty">
              <EmptyState
                icon={<Plus />}
                title="Start your first session"
                className="rounded-xl border border-dashed border-border py-14"
                action={
                  <Button size="sm" asChild>
                    <Link to="/projects/$projectId/new" params={params}>
                      Start a session
                    </Link>
                  </Button>
                }
              >
                A session is one agent working on one task, in its own copy of the code. You review
                what it did before anything is merged.
              </EmptyState>
            </div>
          )}
        </div>
        <aside className="space-y-8">
          <section>
            <SectionHeading>Coming up</SectionHeading>
            <NextRuns projectId={project.id} limit={5} />
          </section>
          <ProjectSpendCard projectId={project.id} />
        </aside>
      </div>
    </Body>
  );
}

/** A project (§8.4, §9, §10.1): its factory, its sessions, GitHub and its settings, one at a time. */
export function ProjectPage({
  projectId,
  tab,
  sessionView = "active",
  factoryView,
  work,
}: {
  projectId: string;
  /** Without one: the factory where the project runs one, else its sessions. */
  tab?: ProjectTab;
  /** Active sessions, or the archived ones. */
  sessionView?: SessionView;
  factoryView?: FactoryPanelView;
  /** The local work item or change that is open. */
  work?: number;
}) {
  const { data } = useSnapshot();
  if (!data) return null;
  const project = data.projects.find((p) => p.id === projectId);
  if (!project) {
    return (
      <EmptyState icon={<FolderX />} title="Project not found" className="flex-1">
        It may have been archived.
      </EmptyState>
    );
  }
  const factory = isFactoryMode(project.autonomyMode);
  const home = factory && sessionView === "active" ? "factory" : "sessions";
  const section = !tab || (tab === "factory" && !factory) ? home : tab;
  return (
    <>
      <ProjectHeader project={project} section={section} />
      {(section === "factory" || section === "sessions") && (
        <div className="w-full max-w-7xl shrink-0 px-4 pt-4 empty:hidden sm:px-6">
          <SecureFoundationStatus projectId={projectId} />
        </div>
      )}
      {section === "factory" ? (
        <FactoryPanel project={project} view={factoryView} />
      ) : section === "github" ? (
        <Body>
          {project.kind === "local" && tracksWork(project) ? (
            <LocalWork project={project} openNumber={work} />
          ) : (
            <ProjectGithub project={project} />
          )}
        </Body>
      ) : section === "settings" ? (
        <Body className="max-w-3xl space-y-8">
          <ProjectMode key={project.id} project={project} />
          <ProjectSettings project={project} />
          <ProjectExecution project={project} />
          <DevPreviewProjectSettings project={project} />
        </Body>
      ) : (
        <Sessions project={project} view={sessionView} />
      )}
    </>
  );
}
