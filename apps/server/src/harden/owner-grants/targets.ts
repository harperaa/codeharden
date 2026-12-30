import type { InboxItem } from "@codeden/contracts";
import { ToolError } from "../../mcp/define";
import { agentSessionOf, projectFor } from "../../mcp/tools/shared/helpers";
import type { AppServices } from "../../services/container";
import type { Control } from "./control";
import { at, type Doc } from "./docs";
import type { Manager } from "./grants";
import { isOwnerNotice } from "./inform";

/**
 * Which project a change is in, found from what it names and never from what the manager says it
 * is: the grant must reach that project. Null: the app itself, or something of every project.
 */

export interface TargetCall {
  projectId?: string | undefined;
  id?: string | undefined;
  change: Doc;
}

export interface Found {
  projectId: string | null;
  /** The full id, when a session was named by the start of it. */
  id?: string;
}

function needId(control: Control, id: string | undefined): string {
  if (!id) throw new ToolError(`${control.name} needs \`id\`.`);
  return id;
}

/** The project the manager works on: a PM's own, or the one the orchestrator names. */
export function managedProject(
  services: AppServices,
  manager: Manager,
  projectId: string | undefined,
): string {
  if (manager.holder.role === "pm") {
    if (projectId && projectId !== manager.holder.projectId) {
      throw new ToolError("You manage one project; leave projectId out.");
    }
    return manager.holder.projectId;
  }
  if (!projectId) throw new ToolError("Say which project (projectId); list_projects has the ids.");
  return projectFor(services, projectId).id;
}

/** An agent session of the project; never a manager's, so nobody changes their own. */
export function managedSession(
  services: AppServices,
  manager: Manager,
  call: { projectId?: string | undefined; id: string },
) {
  const found = services.sessionRepo.find(call.id)?.session;
  if (call.id === manager.session.id || (found && found.role !== "agent")) {
    throw new ToolError(
      "That is a manager's own session. Its permission level and its cards are the owner's.",
    );
  }
  const projectId =
    manager.holder.role === "pm"
      ? manager.holder.projectId
      : (call.projectId ?? found?.projectId ?? undefined);
  if (!projectId) throw new ToolError(`No agent session ${call.id}. Give its full id.`);
  return agentSessionOf(services, call.id, projectId);
}

/** The inbox item, unless it is one a manager can't settle. */
export function managedItem(services: AppServices, id: string): InboxItem {
  const item = services.inbox.find(id);
  if (!item) throw new ToolError(`No inbox item ${id}.`);
  if ((item.kind === "approval" || item.kind === "question") && item.status === "open") {
    throw new ToolError(
      "An approval card or a question gets an answer, with answer_approval. It isn't just closed.",
    );
  }
  if (isOwnerNotice(item)) {
    throw new ToolError("That message tells the owner what was done for them; it is theirs.");
  }
  return item;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** An automation's project; null when it runs in every project. */
function automationProject(services: AppServices, id: string): string | null {
  const { target } = services.automations.definitions.get(id);
  return target.type === "project" ? target.projectId : null;
}

export function targetOf(
  services: AppServices,
  manager: Manager,
  control: Control,
  call: TargetCall,
): Found {
  const named = text(call.change.projectId);
  switch (control.target) {
    case "app":
      return { projectId: null };
    case "project":
      return { projectId: managedProject(services, manager, call.projectId) };
    case "session": {
      const id = needId(control, call.id);
      const session = managedSession(services, manager, { projectId: call.projectId, id });
      return { projectId: session.projectId, id: session.id };
    }
    case "automation_new":
      return { projectId: named ? projectFor(services, named).id : null };
    case "automation": {
      const own = automationProject(services, needId(control, call.id));
      const { target: to } = call.change;
      // Anything but exactly its own project is a move, which only a grant for all of them covers.
      const stays =
        (to === undefined || (at(to, "type") === "project" && at(to, "projectId") === own)) &&
        (!("projectId" in call.change) || call.change.projectId === own);
      // One of every project is changed for all of them, whichever project was named.
      return { projectId: stays ? own : null };
    }
    case "automation_in_project": {
      const own = automationProject(services, needId(control, call.id));
      if (!named) throw new ToolError(`${control.name} needs \`change.projectId\`.`);
      if (own && own !== named) throw new ToolError("That automation belongs to another project.");
      return { projectId: projectFor(services, named).id };
    }
    case "automation_run":
      return { projectId: services.automations.runs.get(needId(control, call.id)).projectId };
    case "inbox":
      return { projectId: managedItem(services, needId(control, call.id)).projectId };
    case "inbox_many": {
      const ids = Array.isArray(call.change.ids) ? call.change.ids : [];
      if (ids.length === 0) throw new ToolError(`${control.name} needs \`change.ids\`.`);
      const projects = new Set(ids.map((id) => managedItem(services, String(id)).projectId));
      const [only] = projects;
      return { projectId: projects.size === 1 ? (only ?? null) : null };
    }
    case "conflict":
      return {
        projectId: services.orchestration.conflicts.get(needId(control, call.id)).projectId,
      };
  }
}
