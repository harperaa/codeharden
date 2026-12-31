import { z } from "zod";
import { Id, Timestamp } from "./common";
import { AUTONOMY_MODES } from "./factory";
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

/**
 * What the owner's words name themselves, beside the covers they give. The server reads it from
 * the owner's message once and keeps it: it is never read again from the kept quote. What is left
 * out wasn't named.
 */
export const OwnerNamed = z.object({
  /** "Change anything I can change." */
  anything: z.boolean().optional(),
  /** "Change whatever setting is needed." */
  anySetting: z.boolean().optional(),
  /** The factory modes to switch to. */
  modes: z.array(z.enum(AUTONOMY_MODES)).max(AUTONOMY_MODES.length).optional(),
  /** "Turn the factory off." */
  factoryOff: z.boolean().optional(),
  autoMerge: z.boolean().optional(),
  /** The highest daily budget they named. */
  dailyBudgetUsd: z.number().nonnegative().optional(),
  /** “Require CI” off. */
  ciOff: z.boolean().optional(),
  verificationOff: z.boolean().optional(),
  /** The factory's audit command, changed or removed. */
  auditCommand: z.boolean().optional(),
  /** Pull requests by number, and authors (lower case, without the @). */
  pullRequests: z.array(z.int().nonnegative()).max(100).optional(),
  authors: z.array(z.string().min(1).max(100)).max(100).optional(),
  /** Pull requests they said to leave out. */
  leftOut: z.array(z.int().nonnegative()).max(100).optional(),
});
export type OwnerNamed = z.infer<typeof OwnerNamed>;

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
  /** What those words name; absent: nothing by name. */
  named: OwnerNamed.optional(),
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

/**
 * Under what a manager acted for the owner: kept beside a fact (a merge past verification, the
 * verification switch, a release), so a page can say who asked for it.
 */
export const ActedForOwner = z.object({
  /** The manager that did it. */
  role: z.enum(["orchestrator", "pm"]),
  sessionId: Id,
  /** The grant it used; null: the owner's own message, in the turn that message started. */
  grantId: Id.nullable(),
  /** The owner's words, tokens blacked out. */
  quote: z.string().min(1).max(2000),
});
export type ActedForOwner = z.infer<typeof ActedForOwner>;

/**
 * `owner.release.started`: a manager started a release (or a publish) because the owner asked.
 * Recorded when the work is handed to the session that releases, or when that session's release
 * card is allowed, so before the tag exists.
 */
export const OwnerRelease = z.object({
  id: Id,
  projectId: Id,
  /** The release's tag, when it was known then. */
  tag: z.string().min(1).max(200).nullable(),
  /** The agent session that does the release; null when it wasn't named. */
  releaseSessionId: Id.nullable(),
  askedBy: ActedForOwner,
  at: Timestamp,
});
export type OwnerRelease = z.infer<typeof OwnerRelease>;

/** `GET /api/harden/owner-grants/releases?projectId=`: newest first. */
export const OwnerReleasesResponse = z.object({ releases: z.array(OwnerRelease) });
export type OwnerReleasesResponse = z.infer<typeof OwnerReleasesResponse>;

/**
 * Who asked for a release, from `started` (any order): the one that named its tag, else the
 * newest one without a tag from the day before the tag was made, unless an earlier release was
 * tagged after it (`otherTagTimes`), which then was its release. Null: nobody is known.
 */
export function releaseAskedBy(
  release: { tag: string; taggedAt: string },
  started: readonly OwnerRelease[],
  otherTagTimes: readonly string[] = [],
): OwnerRelease | null {
  const newest = [...started].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const named = newest.find((r) => r.tag === release.tag);
  if (named) return named;
  const tagged = Date.parse(release.taggedAt);
  const found = newest.find((r) => {
    const age = tagged - Date.parse(r.at);
    return r.tag === null && age >= 0 && age <= 24 * 60 * 60 * 1000;
  });
  if (!found) return null;
  const from = Date.parse(found.at);
  const taken = otherTagTimes.some((t) => Date.parse(t) >= from && Date.parse(t) < tagged);
  return taken ? null : found;
}

/** `GET /api/harden/owner-grants`: the live grants, newest first. */
export const OwnerGrantsResponse = z.object({ grants: z.array(OwnerGrant) });
export type OwnerGrantsResponse = z.infer<typeof OwnerGrantsResponse>;
