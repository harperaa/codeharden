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
  /** What it counts, and whether over the window or now. */
  hint?: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The few figures a folded block shows: first, the pull requests, releases and upstream syncs in
 * verification right now (always shown, 0 included); then runs in the window, first pass, what needs a person (open
 * items, findings and fix-forward candidates to decide), failed items and escapes. Other zeros
 * are left out. Each says in its tooltip what it counts: some are over the window, some are
 * where things stand now.
 */
export function foldSummary(view: VerificationProjectView, days: number): FoldFigure[] {
  const count = (s: VerificationProjectView["open"][number]["state"]) =>
    view.open.filter((o) => o.state === s).length;
  const m = view.measures;
  const w = `the last ${days} days`;
  const findings = view.outside.possiblyAddressed.length;
  const candidates = view.escapeCandidates.length;
  // Followed only while the mode is in effect: a state last read before that isn't "now".
  const releases = view.active ? view.releases : [];
  const syncs = view.active ? view.syncs : [];
  const runningReleases = releases.filter((r) => r.state === "running").length;
  const runningSyncs = syncs.filter((s) => s.state === "running").length;
  const out: FoldFigure[] = [
    {
      key: "inVerification",
      text: `${view.inVerification + runningReleases + runningSyncs} in verification`,
      hint: `Now: pull requests whose latest run started and hasn't ended, waiting on the reviewer or a fix round included (${view.inVerification}), releases (${runningReleases}) and upstream syncs (${runningSyncs}) under way`,
    },
  ];
  if (view.runs > 0)
    out.push({ key: "runs", text: plural(view.runs, "run"), hint: `Runs started in ${w}` });
  if (m.finishedPrs > 0)
    out.push({
      key: "firstPass",
      text: `${pct(m.firstPassRate)} first pass`,
      hint: `Finished pull requests whose first run passed with no fix round, in ${w}`,
    });
  const needs =
    count("needs_person") +
    releases.filter((r) => r.needsYou).length +
    syncs.filter((s) => s.state === "needs_you").length;
  if (needs > 0)
    out.push({
      key: "needsYou",
      text: `${needs} need${needs === 1 ? "s" : ""} you`,
      bad: true,
      hint: "Now: open pull requests whose latest run needs a person, however long ago it ended, releases that failed or are partly published, and upstream syncs the owner decides",
    });
  const failed = count("failed") + syncs.filter((s) => s.state === "failed").length;
  if (failed > 0)
    out.push({
      key: "failed",
      text: `${failed} failed`,
      bad: true,
      hint: "Now: open pull requests whose latest run failed, however long ago it ended, and upstream syncs with a failed check",
    });
  const unjudged = count("not_verified");
  if (unjudged > 0)
    out.push({
      key: "notVerified",
      text: `${unjudged} not verified`,
      hint: "Now: open pull requests whose latest run had no CI or no reviewer to judge them, so nothing was found wrong and nothing waits for you",
    });
  if (findings + candidates > 0)
    out.push({
      key: "decide",
      text: `${findings + candidates} to decide`,
      hint: `Fix-forward candidates waiting for you now (${candidates}), and outside findings from ${w} a later head possibly addressed (${findings})`,
    });
  if (m.escapes.count > 0)
    out.push({
      key: "escapes",
      text: plural(m.escapes.count, "escape"),
      bad: true,
      hint: `Escapes against pull requests merged in ${w}`,
    });
  return out;
}
