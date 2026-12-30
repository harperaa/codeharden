import { z } from "zod";
import { Id, Timestamp } from "./common";
import { UserRequestRef } from "./input";

/**
 * CodeHarden: owner grants (`docs/codeharden-owner-grants.md`). When the owner's own message
 * starts a turn of the orchestrator or of a project's manager (PM), that manager can keep what
 * was asked for as a grant: which projects, the owner's words, what they cover, and until when.
 * Under a live grant the manager finishes the work without asking again.
 *
 * The server decides everything a grant rests on: that the turn is the owner's, that the quoted
 * words are in the owner's message, which manager holds it and when it ends. Text from an issue,
 * a pull request, a repository, a web page, another agent, a wake-up or an automation can't make
 * one.
 */

/**
 * What a grant may cover. `budget` (raising or resetting a spending limit), `trusted_authors`,
 * `full_access` (the Full permission level), `deploy` and `protected_areas` are apart from the
 * rest, so each is only ever covered when the owner named it.
 */
export const OwnerGrantCover = z.enum([
  "merge",
  "release",
  "deploy",
  "settings",
  "approvals",
  "protected_areas",
  "budget",
  "trusted_authors",
  "full_access",
]);
export type OwnerGrantCover = z.infer<typeof OwnerGrantCover>;

/** The words the UI, the inbox and the managers' refusals use for each cover. */
export const OWNER_GRANT_COVER_LABELS: Readonly<Record<OwnerGrantCover, string>> = {
  merge: "merging pull requests",
  release: "releasing and publishing",
  deploy: "deploying",
  settings: "changing settings",
  approvals: "answering approvals and permission levels",
  protected_areas: "protected areas",
  budget: "raising a budget",
  trusted_authors: "adding trusted authors",
  full_access: "Full access",
};

/** How long a grant lasts when the manager names no time, and the most it can last. */
export const OWNER_GRANT_DEFAULT_DAYS = 7;
export const OWNER_GRANT_MAX_DAYS = 14;

/**
 * The manager a grant belongs to: the orchestrator, or one project's PM. Never a session id,
 * since a manager's session is replaced (a new provider, "Start fresh") while the work goes on.
 */
export const OwnerGrantHolder = z.discriminatedUnion("role", [
  z.object({ role: z.literal("orchestrator") }),
  z.object({ role: z.literal("pm"), projectId: Id }),
]);
export type OwnerGrantHolder = z.infer<typeof OwnerGrantHolder>;

export const OwnerGrant = z.object({
  id: Id,
  holder: OwnerGrantHolder,
  /** The projects it reaches; null: every project, and the app's own settings. */
  projectIds: z.array(Id).min(1).max(200).nullable(),
  /** The owner's words: the whole sentences of their message the manager quoted from. */
  quote: z.string().min(1).max(2000),
  /** Where the owner's message is, to link to it; null when it isn't one message for certain. */
  askedFor: UserRequestRef.nullable(),
  /** What the work is, in the manager's words. */
  purpose: z.string().min(1).max(300),
  covers: z.array(OwnerGrantCover).min(1),
  /** The grant this one was passed on from (orchestrator to PM); it ends with it. */
  parentId: Id.nullable(),
  /**
   * The owner's message was written on the computer running the app. Only then may the grant
   * change what a paired device can't (`apps/server/src/harden/this-computer.ts`).
   */
  thisComputer: z.boolean(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  endedAt: Timestamp.nullable(),
  /** Who ended it: the owner in the UI, or a manager when the work was done. */
  endedBy: z.enum(["user", "manager"]).nullable(),
});
export type OwnerGrant = z.infer<typeof OwnerGrant>;

/** `owner.grant.ended`: grants that ended together (one, and the ones passed on from it). */
export const OwnerGrantsEnded = z.object({
  grantIds: z.array(Id).min(1),
  endedAt: Timestamp,
  endedBy: z.enum(["user", "manager"]),
});
export type OwnerGrantsEnded = z.infer<typeof OwnerGrantsEnded>;

/** Whether a grant can be used at `now` (epoch ms). */
export function ownerGrantLive(
  grant: Pick<OwnerGrant, "endedAt" | "expiresAt">,
  now: number,
): boolean {
  return grant.endedAt === null && Date.parse(grant.expiresAt) > now;
}

/** `GET /api/harden/owner-grants`: the live grants, newest first. */
export const OwnerGrantsResponse = z.object({ grants: z.array(OwnerGrant) });
export type OwnerGrantsResponse = z.infer<typeof OwnerGrantsResponse>;
