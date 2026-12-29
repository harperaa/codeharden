import type { FactoryLimits, Session, VerificationChangeClass } from "@codeden/contracts";
import { docsOnly } from "../../services/factory/checks";
import { clashGroups } from "../../services/factory/fast-merge";
import type { FactoryPr } from "../../services/factory/github-port";
import { changedPaths, isDocFile } from "../../services/factory/policy";
import { changeSize } from "../../services/factory/size";
import { isTrustedAuthor, trustedLogins } from "../../services/factory/trust";
import { protectedPaths, sensitiveAreas } from "../dashboard/sensitive";

/**
 * Which pull requests verification takes, and how hard it reviews them
 * (`docs/codeharden-verification-design.md` §3.1). Pure: the service reads the facts through its
 * own ports and passes them in.
 */

/** Work keys of sessions verification never verifies: the factory's own, and its own sessions. */
const SKIPPED_WORK_KEYS = ["factory:", "harden:verify:"];

/** How a session may have been started for its pull request to be verified by the mode. */
const VERIFIED_STARTERS = new Set(["user", "pm", "orchestrator", "automation"]);

/** A pull request as `qualifies` reads it (the verification port's own read of GitHub). */
export interface PrFacts {
  number: number;
  state: "open" | "closed" | "merged";
  draft: boolean;
  baseBranch: string;
  headBranch: string;
  headSha: string | null;
  /** `owner/repo` of the head's repository; null when GitHub didn't say (a deleted fork). */
  headRepo: string | null;
  author: string | null;
  title: string;
  labels: string[];
}

export type Qualifies =
  | { qualifies: true }
  | {
      qualifies: false;
      /** `sync` and `factory` are answered on request; the others only say why not by itself. */
      kind: "sync" | "factory" | "closed" | "draft" | "base" | "session" | "outside";
      why: string;
    };

/**
 * Whether verification mode takes this pull request by itself (§3.1, "Which pull requests
 * qualify"). `sync` is the Dashboard's own test (`isSyncPr`), passed in as a boolean; `owned` is
 * `ownership(...)`'s answer for the session the GitHub sync linked to it.
 */
export function qualifies(i: {
  pr: PrFacts;
  session: Pick<Session, "startedBy" | "workKey" | "projectId"> | null;
  projectId: string;
  defaultBranch: string;
  factoryItem: boolean;
  sync: boolean;
  owned: boolean;
}): Qualifies {
  if (i.sync) {
    return {
      qualifies: false,
      kind: "sync",
      why: "An upstream sync: it keeps its own path (the 48-hour quarantine and the owner's decision) and is never verified here",
    };
  }
  if (i.factoryItem) {
    return {
      qualifies: false,
      kind: "factory",
      why: "A factory item's pull request: the factory checks it already",
    };
  }
  if (i.pr.state !== "open") {
    return { qualifies: false, kind: "closed", why: `The pull request is ${i.pr.state}` };
  }
  if (i.pr.draft) {
    return { qualifies: false, kind: "draft", why: "A draft: it is verified once marked ready" };
  }
  if (i.pr.baseBranch !== i.defaultBranch) {
    return {
      qualifies: false,
      kind: "base",
      why: `Its base is ${i.pr.baseBranch}, not the default branch ${i.defaultBranch}`,
    };
  }
  if (!sessionQualifies(i.session, i.projectId)) {
    return {
      qualifies: false,
      kind: "session",
      why: "No session of this project that a person, the PM, the orchestrator or an automation started opened it",
    };
  }
  if (!i.owned) {
    return {
      qualifies: false,
      kind: "outside",
      why: "An outside pull request: verified only on request",
    };
  }
  return { qualifies: true };
}

/**
 * Whether a session's pull request may be verified by the mode (and so get a preflight): a
 * session of this project that a person, the PM, the orchestrator or an automation started, and
 * neither the factory's own (`factory:`) nor verification's.
 */
export function sessionQualifies(
  s: Pick<Session, "startedBy" | "workKey" | "projectId"> | null,
  projectId: string,
): boolean {
  return (
    !!s &&
    s.projectId === projectId &&
    VERIFIED_STARTERS.has(s.startedBy.kind) &&
    !SKIPPED_WORK_KEYS.some((k) => s.workKey.startsWith(k))
  );
}

export type Ownership = { owned: true } | { owned: false; why: string };

/**
 * The ownership test (§3.1): the head is in this repository, its author is this install's
 * account or a trusted author, and the head is a commit the session itself holds (its branch's
 * tip in its own checkout, or, on this computer only, an ancestor of it: `tipHolds`). Never
 * decided from the branch name.
 */
export function ownership(i: {
  headRepo: string | null;
  repo: string;
  author: string | null;
  viewer: string | null;
  limits: Pick<FactoryLimits, "trustedAuthors">;
  headSha: string | null;
  /** The session's own branch tip, as its runner reports it; null when unknown. */
  tip: string | null;
  /** On this computer: the head is an ancestor of the tip. Always false for a sandbox. */
  tipHolds: boolean;
}): Ownership {
  if (!i.headRepo || i.headRepo.toLowerCase() !== i.repo.toLowerCase()) {
    return { owned: false, why: "Its head is in another repository (a fork)" };
  }
  if (!isTrustedAuthor(i.author, trustedLogins(i.limits, i.viewer))) {
    return { owned: false, why: `Its author ${i.author ?? "(unknown)"} isn't trusted here` };
  }
  if (!i.headSha || !i.tip || (i.tip !== i.headSha && !i.tipHolds)) {
    return { owned: false, why: "Its head isn't a commit the session itself holds" };
  }
  return { owned: true };
}

/**
 * The change's class from the diff alone (§3.1): `sensitive` (one protected, sensitive,
 * workflow, dependency or migration file is enough), else `docs_only`, else `small` (at most
 * `smallChangeLines` lines as `changeSize` counts them, and no new file), else `ordinary`.
 */
export function changeClass(
  pr: FactoryPr,
  addedFiles: readonly string[],
  project: { protectedGlobs: readonly string[]; smallChangeLines: number },
): VerificationChangeClass {
  const paths = changedPaths(pr);
  if (
    protectedPaths(paths, project.protectedGlobs).length > 0 ||
    sensitiveAreas(paths).length > 0 ||
    paths.some((p) => p.startsWith(".github/workflows/")) ||
    clashGroups(paths).size > 0
  ) {
    return "sensitive";
  }
  if (docsOnly(pr)) return "docs_only";
  if (changeSize(pr).lines <= project.smallChangeLines && addedFiles.length === 0) return "small";
  return "ordinary";
}

/**
 * Whether a push changed documentation only (phase 3b's "CI on docs-only pushes"): every path the
 * compare from the previous head lists is documentation. An empty compare says nothing (null).
 */
export function pushDocsOnly(paths: readonly string[]): boolean | null {
  return paths.length === 0 ? null : paths.every(isDocFile);
}
