import { Link } from "@tanstack/react-router";
import { SquarePen } from "lucide-react";
import { useActiveProject } from "@/lib/active-project";
import { useUiStore } from "@/stores/ui";

/**
 * Starts a session in the project you're in (or were in last). The New session view names the
 * project and lets you change it, so nothing starts in the wrong place unseen.
 */
export function NewSessionAction({ rail = false }: { rail?: boolean }) {
  const project = useActiveProject();
  const className = rail
    ? "flex size-9 items-center justify-center rounded-lg text-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:size-10"
    : "flex min-h-9 w-full items-center gap-2.5 rounded-lg border border-sidebar-border bg-sidebar-accent/70 px-2.5 text-[13px] font-medium text-sidebar-accent-foreground outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:min-h-11";
  const content = (
    <>
      <SquarePen className="size-4" />
      {!rail && "New session"}
    </>
  );
  if (!project) {
    return (
      <button
        type="button"
        aria-label="New session"
        title="Add a project first"
        className={className}
        onClick={() => {
          useUiStore.getState().setNavOpen(false);
          useUiStore.getState().setAddProjectOpen(true);
        }}
      >
        {content}
      </button>
    );
  }
  return (
    <Link
      to="/projects/$projectId/new"
      params={{ projectId: project.id }}
      aria-label="New session"
      title={`New session in ${project.name}`}
      className={className}
    >
      {content}
    </Link>
  );
}
