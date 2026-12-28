import { z } from "zod";
import { HardenRefChange } from "./harden-sandboxes-protection";

/**
 * A security hold on a session (final review of the fixes, F1): the server read the repository's
 * refs around a push from the session's sandbox (`docs/sandboxes.md`, "The push window") and
 * found something other than what the app's own pushes explain, or couldn't complete the check.
 * While a session is held the server interrupts its running turn and refuses, from every device
 * and every agent tool: a new turn, an answer, a queued message, a push, `create_pull_request`, a
 * handoff, a dev preview's start, a public link and any further GitHub token rule at the
 * provider's proxy for its sandbox. Only a person on the computer running the app lifts it.
 */

/** Why the session is held. */
export const HardenSecurityHoldReason = z.enum([
  /** Refs that only the app's own pushes should have moved changed during or after the window. */
  "refs_changed",
  /** The refs couldn't be read after the window, so the check couldn't be completed. */
  "refs_unreadable",
]);
export type HardenSecurityHoldReason = z.infer<typeof HardenSecurityHoldReason>;

/** The most changed refs one hold lists; the rest are counted (`moreChanges`). */
export const HARDEN_SECURITY_HOLD_MAX_CHANGES = 100;

/** One held session. */
export const HardenSecurityHold = z.object({
  sessionId: z.string().min(1).max(200),
  projectId: z.string().max(200).nullable(),
  /** `owner/repo`. */
  repo: z.string().min(1).max(300),
  reason: HardenSecurityHoldReason,
  /** The check that found it: the reading right after the window, or the later re-check. */
  check: z.enum(["after", "late"]),
  /** The refs that changed (none for `refs_unreadable`). */
  changes: z.array(HardenRefChange).max(HARDEN_SECURITY_HOLD_MAX_CHANGES),
  /** Changed refs beyond the ones listed. */
  moreChanges: z.int().min(0),
  /** What went wrong reading the refs (for `refs_unreadable`); never a credential. */
  detail: z.string().max(500).nullable(),
  /** What the hold stopped when it was raised, in the person's words. */
  stopped: z.array(z.string().max(300)).max(20),
  raisedAt: z.iso.datetime(),
});
export type HardenSecurityHold = z.infer<typeof HardenSecurityHold>;

/** `GET /api/harden/sandboxes/security-holds`. */
export const HardenSecurityHolds = z.object({
  holds: z.array(HardenSecurityHold),
  /**
   * The holds file couldn't be read: every session that runs in a cloud sandbox is treated as
   * held until it is repaired on this computer.
   */
  unreadable: z.boolean(),
  /**
   * The record of owed ref checks (`ref-watch.json`) couldn't be read (the fixes' verification,
   * N1): the checks it held can't be run, so every session that runs in a cloud sandbox is held
   * the same way until it is repaired on this computer. Absent from older servers.
   */
  refWatchUnreadable: z.boolean().optional(),
  /** The request came from another device, which sees the holds but can't lift them. */
  remote: z.boolean(),
});
export type HardenSecurityHolds = z.infer<typeof HardenSecurityHolds>;

/** The 409 code everything a held session refuses carries. */
export const HARDEN_SECURITY_HOLD_CODE = "security_hold";

/** What the hold stops, as the notice and the page say it. */
export const HARDEN_SECURITY_HOLD_TEXT = {
  held: "This session is held by a security notice about its sandbox's push: its sandbox is stopped, and no turn, answer, queued message, push, pull request, handoff, dev preview or public link goes through for it until a person lifts the hold in Settings › Sandboxes › Security holds on the computer running the app.",
  unreadable:
    "The security holds file couldn't be read, so every session in a cloud sandbox is held until it is repaired in Settings › Sandboxes › Security holds on the computer running the app.",
  refWatchUnreadable:
    "The record of the ref checks owed after sandbox pushes couldn't be read, so every session in a cloud sandbox is held until it is repaired in Settings › Sandboxes › Security holds on the computer running the app.",
  howToLift:
    "Check the refs on GitHub first. Lift the hold in Settings › Sandboxes › Security holds, on the computer running the app; another device, an agent tool and the inbox's own dismiss don't lift it.",
  detection:
    "This is detection after the fact, never prevention: the GitHub token at the provider's proxy works for any ref of the repository while a push runs, and the app's readings miss a change undone between two of them and an update that lands after the last. Rulesets on every branch and tag are the boundary.",
} as const;
