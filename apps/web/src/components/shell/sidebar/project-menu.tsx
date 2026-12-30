import type { Project } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  BookOpenText,
  Bot,
  Pin,
  PinOff,
  Settings2,
  Workflow,
} from "lucide-react";
import { useProjectActions } from "@/lib/project-actions";
import type { RowMenuEntry } from "./row-menu";

/** Where a project sits in its group (pinned or not), for Move up / Move down. */
export interface GroupPosition {
  index: number;
  count: number;
}

/**
 * A project row's menu: its pages, pin or unpin, keyboard-friendly moves within its group,
 * and archive, which `onArchive` confirms first (`ArchiveProjectDialog`).
 */
export function useProjectMenu(
  project: Project,
  position: GroupPosition,
  onArchive: () => void,
): RowMenuEntry[] {
  const actions = useProjectActions();
  const navigate = useNavigate();
  const params = { projectId: project.id };
  return [
    {
      label: "Project manager",
      icon: <Bot />,
      onSelect: () => void navigate({ to: "/projects/$projectId/pm", params }),
    },
    {
      label: "Automations",
      icon: <Workflow />,
      onSelect: () => void navigate({ to: "/projects/$projectId/automations", params }),
    },
    {
      label: "Instructions",
      icon: <BookOpenText />,
      onSelect: () => void navigate({ to: "/projects/$projectId/memory", params }),
    },
    {
      label: "Settings",
      icon: <Settings2 />,
      onSelect: () =>
        void navigate({ to: "/projects/$projectId", params, search: { tab: "settings" } }),
    },
    "separator",
    {
      label: project.pinned ? "Unpin" : "Pin",
      icon: project.pinned ? <PinOff /> : <Pin />,
      onSelect: () => void actions.setPinned(project, !project.pinned),
    },
    "separator",
    {
      label: "Move up",
      icon: <ArrowUp />,
      disabled: position.index === 0,
      onSelect: () => void actions.moveTo(project.id, position.index - 1),
    },
    {
      label: "Move down",
      icon: <ArrowDown />,
      disabled: position.index >= position.count - 1,
      onSelect: () => void actions.moveTo(project.id, position.index + 1),
    },
    "separator",
    { label: "Archive project", icon: <Archive />, variant: "destructive", onSelect: onArchive },
  ];
}
