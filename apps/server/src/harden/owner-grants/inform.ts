import { randomUUID } from "node:crypto";
import {
  type InboxItem,
  OWNER_GRANT_COVER_LABELS,
  type OwnerGrant,
  redactSecrets,
} from "@codeden/contracts";
import type { InboxService } from "../../services/inbox-service";
import type { Authority, Manager } from "./grants";

/**
 * Every change a manager makes for the owner writes one inbox message: what changed, from what to
 * what, and under which instruction. It informs; nothing waits on it.
 */

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const who = (manager: Manager) =>
  manager.holder.role === "orchestrator" ? "The orchestrator" : "The project manager";

/** "Under: “…” (grant 1234abcd, until …)". */
function under(authority: Authority): string {
  const { grant, quote } = authority;
  const words = `Your instruction: “${quote}”`;
  return grant
    ? `${words} (grant ${grant.id.slice(0, 8)}, until ${grant.expiresAt}).`
    : `${words}.`;
}

const NOTICE_ID = "harden-owner-grant:";

/** A message that tells the owner what was done for them: no manager closes one. */
export const isOwnerNotice = (item: Pick<InboxItem, "id">) => item.id.startsWith(NOTICE_ID);

function put(
  inbox: Pick<InboxService, "put">,
  item: Pick<InboxItem, "title" | "body" | "projectId" | "sessionId">,
): void {
  const now = new Date().toISOString();
  inbox.put({
    id: `${NOTICE_ID}${randomUUID()}`,
    kind: "message",
    status: "open",
    priority: "low",
    // The category of what the app does by itself: no toast asks the owner to act.
    notify: "automation",
    ...item,
    title: clip(redactSecrets(item.title), 200),
    // Room for a whole card (`CARD_SHOWN_MAX`) or change, and the owner's words after it.
    body: item.body === null ? null : clip(redactSecrets(item.body), 60_000),
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    resolution: null,
  });
}

/** Tell the owner about one change. */
export function informChange(
  inbox: Pick<InboxService, "put">,
  authority: Authority,
  change: { what: string; lines: readonly string[]; projectId: string | null },
): void {
  put(inbox, {
    title: `Done for you: ${change.what}`,
    body: [
      `${who(authority.manager)} did this. Nothing waits for you.`,
      ...change.lines,
      under(authority),
    ].join("\n"),
    projectId: change.projectId,
    sessionId: authority.manager.session.id,
  });
}

/** What a grant reaches, in words. */
export function grantReach(grant: OwnerGrant, name: (projectId: string) => string): string {
  return grant.projectIds ? grant.projectIds.map(name).join(", ") : "every project and the app";
}

/** Tell the owner a manager took on what they asked for, and where to end it. */
export function informGrant(
  inbox: Pick<InboxService, "put">,
  manager: Manager,
  grant: OwnerGrant,
  name: (projectId: string) => string,
): void {
  put(inbox, {
    title: `Taken on: ${grant.purpose}`,
    body: [
      grant.parentId
        ? `The orchestrator passed this on to the project manager of ${grantReach(grant, name)}.`
        : `${who(manager)} sees this through without asking again.`,
      `Your words: “${grant.quote}”`,
      `Covers: ${grant.covers.map((c) => OWNER_GRANT_COVER_LABELS[c]).join(", ")}, in ${grantReach(grant, name)}.`,
      `Until the work is done, at the latest ${grant.expiresAt}. End it any time in Settings › General › Owner grants.`,
    ].join("\n"),
    projectId: grant.projectIds?.length === 1 ? (grant.projectIds[0] ?? null) : null,
    sessionId: manager.session.id,
  });
}
