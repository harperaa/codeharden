import type {
  DashboardItemKind,
  DashboardPriority,
  FactoryHeldIssue,
  GitHubIssueRef,
  GithubPr,
  InboxItem,
  Project,
} from "@codeden/contracts";
import type {
  DashboardDeps,
  DashboardFactoryView,
  DashboardSandboxView,
  FactoryNeedRecord,
} from "./deps";

/**
 * A draft item and what a source is (`docs/codeharden-dashboard.md`, "Item model and sources"):
 * each source turns what the app already knows into drafts, and drafts with the same `key` are
 * one item (`sources.ts`).
 */

export interface Draft {
  key: string;
  kind: DashboardItemKind;
  projectId: string;
  title: string;
  /** Set by sources that know it; otherwise derived when the item is finished. */
  priority: DashboardPriority | null;
  createdAt: string;
  updatedAt: string;
  pr: GithubPr | null;
  /** A pull request known only by its reference (not in the projection yet). */
  prRef: { number: number; url: string } | null;
  inbox: InboxItem | null;
  factory: FactoryNeedRecord | null;
  held: FactoryHeldIssue | null;
  issue: GitHubIssueRef | null;
  sessionId: string | null;
  /** What a source read about it in its own words (a sandbox's finding); data for the brief. */
  detail: string | null;
  /** The cloud sandbox it is about (a kept or must-stop sandbox). */
  sandbox: { backend: string; name: string } | null;
}

export interface SourceInput {
  deps: DashboardDeps;
  projects: ReadonlyMap<string, Project>;
  factory: ReadonlyMap<string, DashboardFactoryView>;
  /** What the cloud sandboxes hold for a person, read once per rollup; null without them. */
  sandboxes: DashboardSandboxView | null;
}

export interface DashboardSource {
  id: string;
  collect(input: SourceInput): Draft[];
}

/** The text an item's brief describes: the inbox's, the factory's, the hold's or the source's. */
export function draftBody(d: Draft): string | null {
  return d.inbox?.body ?? d.factory?.reason ?? d.held?.reason ?? d.detail ?? null;
}

/** A draft with nothing but its key, kind, line, title and time. */
export const blank = (
  key: string,
  kind: DashboardItemKind,
  projectId: string,
  title: string,
  at: string,
): Draft => ({
  key,
  kind,
  projectId,
  title,
  priority: null,
  createdAt: at,
  updatedAt: at,
  pr: null,
  prRef: null,
  inbox: null,
  factory: null,
  held: null,
  issue: null,
  sessionId: null,
  detail: null,
  sandbox: null,
});
