import type { Project } from "@codeden/contracts";
import { Check, ChevronDown, FolderPlus } from "lucide-react";
import { ProjectTile } from "@/components/shell/sidebar/project-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSnapshotData } from "@/lib/queries";
import { newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { useUiStore } from "@/stores/ui";

/** The project a new session is for: names it, and changes it. */
export function ProjectPicker({
  project,
  onPick,
}: {
  project: Project;
  onPick: (projectId: string) => void;
}) {
  const projects = useSnapshotData((s) => s.projects, []);
  // A file still uploading would land in the draft it was attached to.
  const uploading = useComposerStore((s) => (s.uploads[newSessionDraftKey(project.id)] ?? 0) > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Project: ${project.name}. Change it`}
          disabled={uploading}
          title={uploading ? "Wait for the file to finish uploading" : undefined}
          className="inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-lg px-1.5 font-medium text-foreground transition-colors outline-none hover:bg-accent disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent pointer-coarse:min-h-11"
        >
          <ProjectTile project={project} className="size-5 text-2xs" />
          <span className="truncate">{project.name}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="max-h-80 w-64">
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onPick(p.id)}>
            <ProjectTile project={p} />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            {p.id === project.id && <Check className="text-primary" aria-label="Current" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => useUiStore.getState().setAddProjectOpen(true)}>
          <FolderPlus /> Add project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
