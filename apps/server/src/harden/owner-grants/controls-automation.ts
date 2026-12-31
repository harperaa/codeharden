import {
  CreateAutomationRequest,
  DuplicateAutomationRequest,
  RunAutomationRequest,
  SetAutomationEnabledRequest,
  UpdateAutomationRequest,
} from "@codeden/contracts";
import { z } from "zod";
import type { Control } from "./control";
import { automationEditRule, automationOnRule } from "./control-rules";
import { type Doc, isDoc } from "./docs";

const automationRead = {
  path: "/automations/:id",
  of: (a: Doc): Doc => (isDoc(a.automation) ? a.automation : a),
};
const inProject = z.object({ projectId: z.string().min(1) });

/** Automations, of a project or of all of them. */
export const AUTOMATION_CONTROLS: readonly Control[] = [
  {
    name: "automation.create",
    what: "A new automation; `enabled: true` switches it on. Without projectId in `change` it runs in every project.",
    method: "POST",
    path: "/automations",
    target: "automation_new",
    body: CreateAutomationRequest,
    rule: automationOnRule,
  },
  {
    name: "automation.update",
    what: "Change an automation (id). One that is on stays on.",
    method: "PATCH",
    path: "/automations/:id",
    target: "automation",
    body: UpdateAutomationRequest,
    rule: automationEditRule,
    read: automationRead,
  },
  {
    name: "automation.delete",
    what: "Delete an automation (id).",
    method: "DELETE",
    path: "/automations/:id",
    target: "automation",
  },
  {
    name: "automation.duplicate",
    what: "Copy an automation (id); the copy is off.",
    method: "POST",
    path: "/automations/:id/duplicate",
    target: "automation",
    body: DuplicateAutomationRequest,
  },
  {
    name: "automation.enable",
    what: "Switch an automation (id) on.",
    method: "POST",
    path: "/automations/:id/enable",
    target: "automation",
    body: SetAutomationEnabledRequest,
    rule: automationOnRule,
    read: automationRead,
  },
  {
    name: "automation.disable",
    what: "Switch an automation (id) off.",
    method: "POST",
    path: "/automations/:id/disable",
    target: "automation",
    body: SetAutomationEnabledRequest,
    read: automationRead,
  },
  {
    name: "automation.clear_override",
    what: "Let a project follow the automation's (id) own switch again.",
    method: "POST",
    path: "/automations/:id/clear-override",
    target: "automation",
    body: inProject,
    rule: automationOnRule,
    read: automationRead,
  },
  {
    name: "automation.run",
    what: "Run an automation (id) now in a project.",
    method: "POST",
    path: "/automations/:id/run",
    target: "automation_in_project",
    body: RunAutomationRequest,
    rule: automationOnRule,
    read: automationRead,
  },
  {
    name: "automation.pause",
    what: "Pause an automation (id) in a project.",
    method: "POST",
    path: "/automations/:id/pause",
    target: "automation_in_project",
    body: inProject,
  },
  {
    name: "automation.resume",
    what: "Resume a paused automation (id) in a project.",
    method: "POST",
    path: "/automations/:id/resume",
    target: "automation_in_project",
    body: inProject,
  },
  {
    name: "automation.skip_next",
    what: "Skip its next run in a project.",
    method: "POST",
    path: "/automations/:id/skip-next",
    target: "automation_in_project",
    body: inProject,
  },
  {
    name: "automation.unskip_next",
    what: "Undo that.",
    method: "POST",
    path: "/automations/:id/unskip-next",
    target: "automation_in_project",
    body: inProject,
  },
  {
    name: "automation.cancel_run",
    what: "Cancel a queued run (id is the run's id).",
    method: "POST",
    path: "/automations/runs/:id/cancel",
    target: "automation_run",
  },
];
