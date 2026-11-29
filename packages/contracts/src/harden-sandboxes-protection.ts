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
});
export type HardenRepoProtection = z.infer<typeof HardenRepoProtection>;

/** The warning for a default branch without protection (§9.5). */
export const HARDEN_UNPROTECTED_WARNING =
  "Default branch not protected: protect it before running sessions in sandboxes. Branch protection is the real boundary: a session in a sandbox pushes only its own branch, but that rule lives in the app, beside the agent.";

/** The warning before a sandbox session starts in a repository that requires signed commits. */
export const HARDEN_SIGNATURES_WARNING =
  "This repository requires signed commits, and commits made in a sandbox aren't signed: GitHub will refuse to merge them into the protected branch.";

/** What couldn't be told, shown in place of a warning. */
export const HARDEN_PROTECTION_UNKNOWN =
  "Whether the default branch is protected couldn't be read: check it on GitHub before running sessions in sandboxes.";
