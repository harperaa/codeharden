import type { Automation } from "@codeden/contracts";
import { type ServerToolContext, ToolError } from "../../mcp/define";
import { automationEditRule } from "./control-rules";
import { changeLines, type Doc, leaves } from "./docs";
import { informChange } from "./inform";

/**
 * The PM's own `update_automation` switches an automation off when it changes what it does. Under
 * a live owner grant that covers settings (and approvals, when its level is raised or Full) it
 * stays on, and the owner is told. Null: no such grant, so it switches off as before.
 */
export function hardenEditUnderGrant(
  ctx: ServerToolContext,
  current: Automation,
  patch: Doc,
): { inform: (updated: Automation) => void } | null {
  const projectId = current.target.type === "project" ? current.target.projectId : null;
  try {
    const authority = ctx.services.orchestration.ownerGrants.authorize(
      ctx,
      { projectId, covers: ["settings", ...automationEditRule(patch, current as unknown as Doc)] },
      {},
    );
    return {
      inform: (updated) => {
        const asked = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        if (leaves(asked).length === 0) return;
        informChange(ctx.services.inbox, authority, {
          what: `Changed the automation ${updated.name}`,
          lines: [
            `It stays ${updated.enabled ? "on" : "off"}.`,
            ...changeLines(asked, current, updated).lines,
          ],
          projectId,
        });
      },
    };
  } catch (error) {
    if (error instanceof ToolError) return null;
    throw error;
  }
}
