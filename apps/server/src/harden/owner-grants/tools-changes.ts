import type { OwnerGrantCover } from "@codeden/contracts";
import { z } from "zod";
import { defineTool, type ServerToolContext, ToolError } from "../../mcp/define";
import { asTool } from "../../mcp/tools/factory/shared";
import { actedFor } from "./acted";
import { callApi } from "./api-bridge";
import type { Control } from "./control";
import { CONTROLS, controlNamed } from "./controls";
import { EXCLUDED } from "./controls-excluded";
import {
  assertPlainKeys,
  at,
  changeLines,
  type Doc,
  isDoc,
  leaves,
  merged,
  same,
  sentLines,
  shownValue,
} from "./docs";
import { verificationApplies } from "./factory-asks";
import type { Authority } from "./grants";
import { informChange } from "./inform";
import { howToName } from "./named-changes";
import { targetOf } from "./targets";

/**
 * `owner_change`: what the owner can change in the web app, changed by a manager for them
 * (`controls.ts`). The order matters: whose project it is, whether the manager may touch it at
 * all, the value as it is, what this change needs on top, and only then the change itself,
 * through the page's own route. Afterwards the owner is told.
 */

const MANAGERS = ["orchestrator", "pm"] as const;

/** How a manager says it may: the same two fields on every tool that acts for the owner. */
export const claimFields = {
  instruction: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      "In a turn the owner's own message started: their words that ask for this, verbatim. Leave out under a grant",
    ),
  grantId: z
    .string()
    .min(1)
    .optional()
    .describe("A live grant of yours. Left out: the newest one that covers this"),
};

const targetFields = {
  projectId: z.string().min(1).optional().describe("The project (a PM: leave out)"),
  id: z.string().min(1).optional().describe("The session, automation, inbox item, … it is about"),
  itemId: z.string().min(1).optional().describe("A factory item's or lesson's id"),
};

const named = (action: string): Control => {
  const control = controlNamed(action);
  if (control) return control;
  throw new ToolError(`No action "${action}". list_owner_controls has the names.`);
};

function filled(path: string, ids: { project: string | null; id?: string; item?: string }): string {
  return path.replace(/:(project|id|item)\b/g, (_all, key: "project" | "id" | "item") => {
    const value = ids[key];
    if (!value)
      throw new ToolError(`This action needs ${key === "item" ? "`itemId`" : `\`${key}\``}.`);
    return encodeURIComponent(value);
  });
}

/** The value a control changes, as the page reads it. */
async function currentValue(
  ctx: ServerToolContext,
  control: Control,
  ids: Parameters<typeof filled>[1],
  thisComputer: boolean,
): Promise<Doc | null> {
  if (!control.read) return null;
  const answer = await callApi(ctx.services, {
    method: "GET",
    path: filled(control.read.path, ids),
    thisComputer,
  });
  if (!isDoc(answer)) return {};
  return control.read.of ? control.read.of(answer) : answer;
}

function checkedChange(control: Control, change: Doc | undefined): Doc {
  assertPlainKeys(change);
  if (!control.body) {
    if (change && leaves(change).length > 0) {
      throw new ToolError(`${control.name} takes no \`change\`.`);
    }
    return {};
  }
  const other = Object.keys(change ?? {}).filter((k) => control.keys && !control.keys.includes(k));
  if (other.length > 0) {
    throw new ToolError(
      `${control.name} doesn't take ${other.join(", ")}. It takes: ${control.keys?.join(", ")}.`,
    );
  }
  return change ?? {};
}

/** What is sent: the change, or the whole value with the change in it. */
function bodyOf(control: Control, change: Doc, now: Doc | null): Doc {
  if (control.whole) return merged(now ?? {}, change);
  if (control.name !== "factory.settings") return change;
  // The route takes the limits whole; the mode has to be there.
  const limits = isDoc(change.limits)
    ? merged((at(now, "limits") as Doc) ?? {}, change.limits, true)
    : undefined;
  return { ...change, mode: change.mode ?? now?.mode, ...(limits ? { limits } : {}) };
}

/** Values that changed along with it, e.g. `enabled` when an automation is switched on. */
function alsoChanged(change: Doc, before: Doc, after: Doc): string[] {
  return Object.keys(after)
    .filter((k) => !(k in change) && !k.endsWith("At") && !isDoc(after[k]))
    .filter((k) => !same(before[k], after[k]))
    .map((k) => `${k}: ${shownValue(before[k])} → ${shownValue(after[k])}`);
}

const titleOf = (control: Control) =>
  (control.what.split(/[.;:]/)[0] ?? control.name).replace(/\s*\([^)]*\)/g, "");

/** Which session, automation or item it was, as the owner knows it. */
function subjectLines(before: Doc | null, id: string | undefined): string[] {
  const name = before?.title ?? before?.name;
  if (typeof name === "string") return [`About: ${shownValue(name)}`];
  return id ? [`About: ${shownValue(id)}`] : [];
}

export const ownerChange = defineTool({
  name: "owner_change",
  description:
    "Change something for the owner that they can change in the app: factory limits and settings, project settings, global settings, an open session's permission level, automations, inbox items and more (list_owner_controls has every action and its fields). Only in a turn the owner's own message started, with their words in `instruction`, or under a live grant that covers it. The owner is told what changed, from what to what; don't ask them again. A refusal says what is missing: don't try another way around it.",
  roles: MANAGERS,
  scope: "global",
  alwaysLoad: true,
  input: z.object({
    action: z.string().min(1).describe("A name from list_owner_controls, e.g. factory.settings"),
    ...targetFields,
    change: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("The fields to change, as that action takes them; only what changes"),
    ...claimFields,
  }),
  handler: async (input, ctx) =>
    asTool(async () => {
      const { services } = ctx;
      const { ownerGrants } = services.orchestration;
      const control = named(input.action);
      const manager = ownerGrants.manager(ctx);
      const change = checkedChange(control, input.change);
      const target = targetOf(services, manager, control, { ...input, change });
      const ids = {
        project: target.projectId,
        id: target.id ?? input.id,
        item: input.itemId,
      };
      const covers: OwnerGrantCover[] = [...(control.covers ?? ["settings"])];
      const need = (more: OwnerGrantCover[]) => ({
        projectId: target.projectId,
        covers: [...new Set([...covers, ...more])],
      });
      const path = filled(control.path, ids);
      let first: Authority;
      try {
        first = ownerGrants.authorize(ctx, need([]), input);
      } catch (error) {
        // Refused already: say everything it takes, so that one question to the owner is enough.
        const now = await currentValue(ctx, control, ids, false).catch(() => null);
        if (now) ownerGrants.authorize(ctx, need(control.rule?.(change, now) ?? []), input);
        throw error;
      }
      const before = await currentValue(ctx, control, ids, first.thisComputer);
      const authority = ownerGrants.authorize(
        ctx,
        need(control.rule?.(change, before ?? {}) ?? []),
        input,
      );
      const verification = !target.projectId || verificationApplies(services, target.projectId);
      const unnamed = control.unnamed?.(change, { ...before, verification }, authority.named) ?? [];
      if (unnamed.length > 0) {
        throw new ToolError(
          `The owner's words don't name ${unnamed.join(" and ")}. Nothing was changed. ${howToName(unnamed)}`,
        );
      }
      await callApi(services, {
        method: control.method,
        path,
        ...(control.body ? { body: bodyOf(control, change, before) } : {}),
        thisComputer: authority.thisComputer,
        acted: actedFor(authority),
      });
      // It is done: whatever happens from here, the owner is told.
      const after = await currentValue(ctx, control, ids, authority.thisComputer).catch(() => null);
      const { expected: _expected, ...asked } = change;
      const diff =
        before && after ? changeLines(asked, before, after) : { lines: [], notApplied: [] };
      const lines = [...diff.lines, ...(before && after ? alsoChanged(change, before, after) : [])];
      const already = before && after && lines.length === 0 && diff.notApplied.length === 0;
      if (already && (leaves(asked).length > 0 || control.method !== "POST")) {
        return { unchanged: `${control.name}: it already was so.`, action: control.name };
      }
      const told = lines.length > 0 ? lines : sentLines(asked);
      informChange(services.inbox, authority, {
        what: titleOf(control),
        lines: [...subjectLines(before, ids.id ?? ids.item), ...told],
        projectId: target.projectId,
      });
      return {
        done: control.name,
        changed: told,
        ...(diff.notApplied.length > 0
          ? {
              notSeenAfterwards: diff.notApplied,
              note: "The value read afterwards doesn't show these. Check their names with list_owner_controls.",
            }
          : {}),
        told: "The owner has a message about it; don't ask them.",
      };
    }),
});

const SCHEMA_MAX = 12_000;

/** An action's `change` as a JSON schema, when it is short enough to help. */
function schemaOf(control: Control): unknown {
  if (!control.body) return "none";
  const schema = z.toJSONSchema(control.body, { io: "input", unrepresentable: "any" });
  return JSON.stringify(schema).length > SCHEMA_MAX
    ? "The same shape as `now`; give only what changes."
    : schema;
}

export const listOwnerControls = defineTool({
  name: "list_owner_controls",
  description:
    "What owner_change can do. Without `action`: every action with one line each, and what stays with the owner and why. With `action` (and its projectId or id): the fields of `change` and the value as it is now.",
  roles: MANAGERS,
  scope: "global",
  input: z.object({ action: z.string().min(1).optional(), ...targetFields }),
  handler: async (input, ctx) =>
    asTool(async () => {
      if (!input.action) {
        return {
          actions: CONTROLS.map((c) => `${c.name}: ${c.what}`),
          staysWithTheOwner: EXCLUDED.map((e) => `${e.what}: ${e.why}`),
        };
      }
      const control = named(input.action);
      const about = { action: control.name, what: control.what, change: schemaOf(control) };
      if (!control.read) return about;
      const manager = ctx.services.orchestration.ownerGrants.manager(ctx);
      const target = targetOf(ctx.services, manager, control, { ...input, change: {} });
      if (target.projectId === null && manager.holder.role === "pm") {
        return { ...about, note: "Only the orchestrator changes this." };
      }
      const ids = { project: target.projectId, id: target.id ?? input.id, item: input.itemId };
      return { ...about, now: await currentValue(ctx, control, ids, false) };
    }),
});
