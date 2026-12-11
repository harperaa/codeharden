import type { VerificationProjectView } from "@codeden/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { pct } from "./use-verification";

/**
 * Which project blocks of the Verification page are folded, kept per browser
 * (`docs/codeharden-verification-page.md`). A project with nothing stored starts folded; the
 * person's own choice for it is kept after that. The Dashboard's folds are its own store.
 */

export const VERIFICATION_VIEW_STORAGE_KEY = "codeharden.verification.view.v1";

export interface VerificationViewState {
  /** A project's choice: true folded, false open. Missing: folded. */
  folded: Record<string, boolean>;
  toggleFold(projectId: string): void;
  /** Fold every block (back to the default, so new projects start folded too). */
  collapseAll(): void;
  /** Open the given projects' blocks. */
  expandAll(projectIds: string[]): void;
}

/** Whether a project's block is folded: folded unless the person opened it. */
export function isFolded(folded: Record<string, boolean>, projectId: string): boolean {
  return folded[projectId] ?? true;
}

export const useVerificationView = create<VerificationViewState>()(
  persist(
    (set) => ({
      folded: {},
      toggleFold: (id) => set((s) => ({ folded: { ...s.folded, [id]: !isFolded(s.folded, id) } })),
      collapseAll: () => set({ folded: {} }),
      expandAll: (ids) =>
        set((s) => ({
          folded: { ...s.folded, ...Object.fromEntries(ids.map((id) => [id, false])) },
        })),
    }),
    { name: VERIFICATION_VIEW_STORAGE_KEY, version: 1 },
  ),
);

/** One figure of a folded block's summary; `bad` ones are shown in the failure colour. */
export interface FoldFigure {
  key: string;
  text: string;
  bad?: boolean;
  /** Its own tooltip, for a figure that isn't over the window. */
  hint?: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The few figures a folded block shows: first, the pull requests in verification right now
 * (always shown, 0 included); then runs in the window, first pass, what needs a person (open
 * items, findings and fix-forward candidates to decide), failed items and escapes. Other zeros
 * are left out.
 */
export function foldSummary(view: VerificationProjectView): FoldFigure[] {
  const count = (s: VerificationProjectView["open"][number]["state"]) =>
    view.open.filter((o) => o.state === s).length;
  const m = view.measures;
  const decide = view.outside.possiblyAddressed.length + view.escapeCandidates.length;
  const out: FoldFigure[] = [
    {
      key: "inVerification",
      text: `${view.inVerification} in verification`,
      hint: "Pull requests in verification right now: their latest run started and hasn't ended, waiting on the reviewer or a fix round included",
    },
    { key: "runs", text: plural(view.runs, "run") },
  ];
  if (m.finishedPrs > 0) out.push({ key: "firstPass", text: `${pct(m.firstPassRate)} first pass` });
  const needs = count("needs_person");
  if (needs > 0)
    out.push({ key: "needsYou", text: `${needs} need${needs === 1 ? "s" : ""} you`, bad: true });
  const failed = count("failed");
  if (failed > 0) out.push({ key: "failed", text: `${failed} failed`, bad: true });
  if (decide > 0) out.push({ key: "decide", text: `${decide} to decide` });
  if (m.escapes.count > 0)
    out.push({ key: "escapes", text: plural(m.escapes.count, "escape"), bad: true });
  return out;
}
