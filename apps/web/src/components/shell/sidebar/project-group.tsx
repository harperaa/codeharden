import type { Project, Session } from "@codeden/contracts";
import type { DraggableAttributes, DraggableSyntheticListeners } from "@dnd-kit/core";
import { Link } from "@tanstack/react-router";
import { ChevronRight, GripVertical, Plus } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { StatusDot } from "@/components/common/status-dot";
import { PmRow, useProjectRowActive } from "@/components/harden/pm-row";
import { statusTone } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useLayoutStore } from "@/stores/layout";
import { ArchiveProjectDialog } from "./archive-project-dialog";
import { childGroup, rowActive, rowBase } from "./nav-row";
import { type GroupPosition, useProjectMenu } from "./project-menu";
import { RowMenu, RowMenuButton, useRowMenu } from "./row-menu";
import { SessionRow } from "./session-row";

const order: Record<string, number> = { waiting: 0, running: 1, starting: 1, failed: 2, queued: 3 };
const LIMIT = 5;

function sortSessions(list: Session[]): Session[] {
  return [...list].sort(
    (a, b) =>
      (order[a.status] ?? 4) - (order[b.status] ?? 4) ||
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
}

/** How many of a project's sessions wait on you, its manager's too, and how many agents work. */
export function projectActivity(sessions: Session[]): { waiting: number; running: number } {
  const open = sessions.filter((s) => !s.archivedAt);
  return {
    waiting: open.filter((s) => s.status === "waiting").length,
    running: open.filter((s) => s.role === "agent" && statusTone[s.status] === "running").length,
  };
}

/** Project tile: initial on a tinted square. */
export function ProjectTile({ project, className }: { project: Project; className?: string }) {
  const hue = (project.slug.split("").reduce((h, c) => h + c.charCodeAt(0), 0) * 29) % 360;
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] text-3xs font-bold uppercase",
        className,
      )}
      style={{
        background: `oklch(0.7 0.11 ${hue} / 0.2)`,
        color: `light-dark(oklch(0.46 0.11 ${hue}), oklch(0.8 0.12 ${hue}))`,
      }}
      aria-hidden
    >
      {project.name.charAt(0)}
    </span>
  );
}

/** Drag wiring from `useSortable`, for a project row in a sortable list (§13). */
export interface ProjectDrag {
  setNodeRef: (element: HTMLElement | null) => void;
  setActivatorNodeRef: (element: HTMLElement | null) => void;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
  style: CSSProperties;
  isDragging: boolean;
}

/**
 * One project in the sidebar: its name opens it, and its manager and active sessions are listed
 * under it. The rest of the project (automations, instructions) is on the project's own tabs.
 * The chevron folds them away. The row drags after a few pixels (so clicks still open),
 * a grip in the gutter starts a keyboard move, and its menu pins, moves and archives the project.
 */
export function ProjectGroup({
  project,
  sessions,
  drag,
  position,
}: {
  project: Project;
  sessions: Session[];
  drag: ProjectDrag;
  position: GroupPosition;
}) {
  const open = useLayoutStore((s) => s.expandedProjects[project.id] ?? false);
  const toggle = useLayoutStore((s) => s.toggleProject);
  const [showAll, setShowAll] = useState(false);
  const active = useProjectRowActive(project.id, open);
  const menu = useRowMenu();
  const [archiving, setArchiving] = useState(false);
  const entries = useProjectMenu(project, position, () => setArchiving(true));
  const agents = sortSessions(sessions.filter((s) => s.role === "agent" && !s.archivedAt));
  const visible = showAll ? agents : agents.slice(0, LIMIT);
  const { waiting, running } = projectActivity(sessions);
  const params = { projectId: project.id };

  return (
    <div
      ref={drag.setNodeRef}
      style={drag.style}
      data-project-id={project.id}
      className={cn(
        "flex flex-col gap-px",
        open && "pb-2",
        drag.isDragging &&
          "relative z-10 rounded-md bg-sidebar shadow-md ring-1 ring-sidebar-border",
      )}
    >
      <RowMenu menu={menu} entries={entries}>
        <div
          {...drag.listeners}
          className={cn(rowBase, "group/head gap-0 p-0 pr-1", active && rowActive)}
        >
          <button
            type="button"
            ref={drag.setActivatorNodeRef}
            {...drag.attributes}
            aria-label={`Reorder ${project.name}`}
            className="absolute top-1/2 -left-3 flex h-5 w-3 -translate-y-1/2 cursor-grab items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none transition-opacity group-hover/head:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring active:cursor-grabbing"
          >
            <GripVertical className="size-3" />
          </button>
          <button
            type="button"
            onClick={() => toggle(project.id)}
            onPointerDown={(e) => e.stopPropagation()}
            className="group/fold relative ml-1.5 flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-sidebar-border focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:size-9"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} ${project.name} project manager and sessions`}
          >
            {/* The tile turns into the fold arrow under the pointer, so the row stays quiet. */}
            <ProjectTile
              project={project}
              className="group-hover/head:opacity-0 group-focus-visible/fold:opacity-0 touch:opacity-100!"
            />
            <ChevronRight
              className={cn(
                "absolute size-3.5 text-muted-foreground opacity-0 transition-transform duration-150 group-hover/head:opacity-100 group-focus-visible/fold:opacity-100 touch:hidden",
                open && "rotate-90",
              )}
            />
          </button>
          <Link
            to="/projects/$projectId"
            params={params}
            draggable={false}
            onClick={() => toggle(project.id, true)}
            title={project.name}
            activeOptions={{ exact: true }}
            aria-current={active ? "page" : undefined}
            className="flex min-h-[var(--nav-row)] min-w-0 flex-1 items-center gap-2 pl-1.5 outline-none after:absolute after:inset-0 after:-z-10 after:rounded-lg focus-visible:after:z-0 focus-visible:after:ring-2 focus-visible:after:ring-sidebar-ring pointer-coarse:min-h-11"
          >
            <span className="truncate font-medium">{project.name}</span>
            {!open && (waiting > 0 || running > 0) && (
              <span
                className="ml-auto flex items-center gap-1.5 pr-1 text-xs text-muted-foreground tabular-nums group-hover/head:hidden"
                title={[
                  waiting > 0 ? `${waiting} waiting on you` : null,
                  running > 0 ? `${running} working` : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                <StatusDot tone={waiting > 0 ? "waiting" : "running"} />
                {waiting > 0 ? waiting : running}
              </span>
            )}
          </Link>
          {/* Actions never start a drag; the row around them does. */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="flex max-w-0 items-center overflow-clip group-hover/head:max-w-none focus-within:max-w-none has-[[data-state=open]]:max-w-none touch:max-w-none"
          >
            <Link
              to="/projects/$projectId/new"
              params={params}
              className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-border hover:text-foreground pointer-coarse:size-9"
              title={`New session in ${project.name}`}
              aria-label={`New session in ${project.name}`}
            >
              <Plus className="size-3.5" />
            </Link>
            <RowMenuButton menu={menu} entries={entries} label={`${project.name} actions`} />
          </div>
        </div>
      </RowMenu>
      <ArchiveProjectDialog
        project={project}
        sessions={sessions}
        open={archiving}
        onOpenChange={setArchiving}
      />

      {open && (
        <div className={childGroup}>
          <PmRow projectId={project.id} sessions={sessions} />
          {visible.map((s) => (
            <SessionRow key={s.id} session={s} />
          ))}
          {agents.length > LIMIT && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className={cn(rowBase, "min-h-7 pl-7 text-xs text-muted-foreground")}
            >
              {showAll ? "Show fewer" : `${agents.length - LIMIT} more`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
