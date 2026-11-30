import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * A GitHub project's default branch as sandboxes see it (`docs/codeharden-cloud-sandboxes.md`
 * §9.5, phase C6): whether it is protected and whether a ruleset requires signed commits, read
 * once per project with the person's GitHub sign-in on the server (`GET` requests only). A run
 * taken over by what it reads shares its sandbox with the push, so branch protection, not a rule
 * in the app's code, is what keeps the default branch safe; the app says so where it matters.
 */
export const HardenRepoProtection = z.object({
  projectId: Id,
  /** `owner/repo`. */
  repo: z.string().min(1).max(300),
  /** The default branch GitHub reports; null when it couldn't be read. */
  defaultBranch: z.string().min(1).max(255).nullable(),
  /** Branch protection or a ruleset guards the default branch; null when GitHub couldn't say. */
  protected: z.boolean().nullable(),
  /** A ruleset (or classic protection) requires signed commits there; null when unknown. */
  signaturesRequired: z.boolean().nullable(),
  checkedAt: Timestamp,
  /** Why something couldn't be read; never a token. */
  error: z.string().max(2000).nullable(),
  /**
   * Whether an active repository ruleset covers every branch, and one every tag, against
   * updates, force pushes or deletion (final review, I-A): while a sandbox's push runs, the token
   * at the provider's proxy can update any ref of the repository, and the proxy can't see which.
   * Null when the rulesets couldn't be read; absent in a reading from before this was asked.
   */
  otherRefs: z
    .object({ branches: z.boolean().nullable(), tags: z.boolean().nullable() })
    .nullable()
    .optional(),
});
export type HardenRepoProtection = z.infer<typeof HardenRepoProtection>;

/** The line about other branches and tags, shown beside the default branch's state. */
export function hardenOtherRefsLine(otherRefs: HardenRepoProtection["otherRefs"] | null): string {
  const said = (value: boolean | null | undefined, what: string) =>
    value === true
      ? `${what}: protected by a ruleset`
      : value === false
        ? `${what}: not protected by a ruleset`
        : `${what}: not known`;
  return `${said(otherRefs?.branches, "Other branches")}. ${said(otherRefs?.tags, "Tags")}. ${HARDEN_OTHER_REFS_ADVICE}`;
}

/** Why other branches and tags matter, and what to do (final review, I-A). */
export const HARDEN_OTHER_REFS_ADVICE =
  "While a push from a sandbox runs, the GitHub token at the provider's proxy works for any branch or tag of this repository, not only the session's own: protect every branch and every tag with rulesets (at least the default branch), and allow updates only on the branches sessions push to.";

/** One ref that changed on GitHub while a sandbox's push window was open. */
export const HardenRefChange = z.object({
  /** The full ref name (`refs/heads/…`, `refs/tags/…`). */
  ref: z.string().min(1).max(300),
  /** Its commit before the window; null when it didn't exist. */
  before: z.string().max(64).nullable(),
  /** Its commit after the window; null when it is gone. */
  after: z.string().max(64).nullable(),
});
export type HardenRefChange = z.infer<typeof HardenRefChange>;

/** The inbox title of a security notice about refs changed during a push window. */
export const HARDEN_REF_NOTICE_TITLE = "Security notice: refs changed during a sandbox's push";

/** The warning for a default branch without protection (§9.5). */
export const HARDEN_UNPROTECTED_WARNING =
  "Default branch not protected: protect it before running sessions in sandboxes. Branch protection is the real boundary: the app pushes only a session's own branch, but that rule lives in the app, beside the agent, and while a push runs the token works for any branch or tag of the repository.";

/** The warning before a sandbox session starts in a repository that requires signed commits. */
export const HARDEN_SIGNATURES_WARNING =
  "This repository requires signed commits, and commits made in a sandbox aren't signed: GitHub will refuse to merge them into the protected branch.";

/** What couldn't be told, shown in place of a warning. */
export const HARDEN_PROTECTION_UNKNOWN =
  "Whether the default branch is protected couldn't be read: check it on GitHub before running sessions in sandboxes.";
