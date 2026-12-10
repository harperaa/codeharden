import { DASHBOARD_LOCAL_ONLY_ACTIONS, type DashboardItem } from "@codeden/contracts";
import type { DashboardSandboxView } from "./deps";
import type { Shape } from "./items";
import type { HoldState } from "./merge-rule";

/** Small parts of the rollup (`service.ts`): the brief's offer line, the hold reader, a remote view. */

/**
 * What the Dashboard offers for an item, in code's words, for the brief: Merge and what it asks
 * to be acknowledged, or the row's own note on what isn't offered. Part of the brief's input, so
 * of its content hash: a brief never quotes a rule that no longer holds.
 */
export function offerLine(shape: Shape): string | null {
  if (shape.actions.some((a) => a.kind === "merge")) {
    const acks = shape.mergeAcknowledgements ?? [];
    return acks.length
      ? `Merge is offered once the owner acknowledges each of: ${acks.map((a) => a.reason).join(" ")}`
      : "Merge is offered.";
  }
  return shape.note ?? null;
}

/**
 * Whether a pull request's session is on a security hold, failing closed (`merge-rule.ts`): the
 * sandboxes' own rule when their view gives one; held when listed, and every session while the
 * holds can't be read, when it doesn't; and every session whose view couldn't be had at all
 * (the holds can't be read, so no session can be told free). A pull request without a session
 * comes from no sandbox.
 */
export function holdReader(
  sandboxes: DashboardSandboxView | null,
  failed: boolean,
): (sessionId: string | null) => HoldState {
  return (sessionId) => {
    if (!sessionId) return null;
    if (failed) return "unreadable";
    if (!sandboxes) return null;
    try {
      if (sandboxes.holdState) return sandboxes.holdState(sessionId);
    } catch {
      return "unreadable";
    }
    if (sandboxes.holds.some((h) => h.sessionId === sessionId)) return "held";
    return sandboxes.holdsUnreadable ? "unreadable" : null;
  };
}

/**
 * An item as another device gets it: actions this computer keeps (`DASHBOARD_LOCAL_ONLY_ACTIONS`)
 * are left out, and the row says where they are.
 */
export function forRemote(item: DashboardItem): DashboardItem {
  const local = item.actions.filter((a) => DASHBOARD_LOCAL_ONLY_ACTIONS.includes(a.kind));
  if (local.length === 0) return item;
  const kept = item.actions.filter((a) => !DASHBOARD_LOCAL_ONLY_ACTIONS.includes(a.kind));
  const primary = kept.some((a) => a.primary);
  const actions = kept.map((a, i) => ({ ...a, primary: primary ? a.primary : i === 0 }));
  const names = local.map((a) => a.label).join(", ");
  return {
    ...item,
    actions,
    note: `${names} is done on the computer running the app, not from this device.`,
  };
}
