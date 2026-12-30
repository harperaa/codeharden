import type { Session } from "@codeden/contracts";
import { Bot } from "lucide-react";
import { StatusDot } from "@/components/common/status-dot";
import { NavRow, useIsActive } from "@/components/shell/sidebar/nav-row";
import { statusLabel } from "@/lib/format";

const pmPath = (projectId: string) => `/projects/${projectId}/pm`;

/**
 * Whether a project's own row in the sidebar is the page on screen. On the project manager's page
 * that is its row below (`PmRow`) while the project is unfolded, so only one row is filled in.
 */
export function useProjectRowActive(projectId: string, open: boolean): boolean {
  const inProject = useIsActive(`/projects/${projectId}`, false);
  const onPm = useIsActive(pmPath(projectId));
  return inProject && !(open && onPm);
}

/**
 * The first row under an unfolded project: its project manager, with its status once it has a
 * thread. Always there, above the sessions and outside their limit.
 */
export function PmRow({ projectId, sessions }: { projectId: string; sessions: Session[] }) {
  const pm = sessions
    .filter((s) => s.role === "pm" && !s.archivedAt)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  return (
    <NavRow
      href={pmPath(projectId)}
      link={{ to: "/projects/$projectId/pm", params: { projectId } }}
      title={pm ? `Project manager · ${statusLabel[pm.status]}` : "Project manager"}
    >
      {/* As wide as a session's status dot to the layout, so the names line up. */}
      <Bot className="-mx-[3px] size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">
        Project manager
        {pm && <span className="sr-only"> · {statusLabel[pm.status]}</span>}
      </span>
      {pm && <StatusDot status={pm.status} />}
    </NavRow>
  );
}
