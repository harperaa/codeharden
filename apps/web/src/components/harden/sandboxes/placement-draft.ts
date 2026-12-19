import type { ProjectExecutionBackend, StartSessionRequestInit } from "@codeden/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Where a project's New session draft will run (`docs/codeharden-cloud-sandboxes.md` §8.1): the
 * place chosen with the "Runs on" picker, kept in the browser beside upstream's draft until the
 * draft starts its session, and the default the picker shows until then (the server's
 * `defaultBackend`), so the start goes where the picker said.
 */
interface PlacementDraftState {
  /** Chosen with the picker, by project id. Kept in the browser. */
  choices: Record<string, ProjectExecutionBackend>;
  /** The default the picker shows, by project id. In memory only: the server says it again. */
  shown: Record<string, ProjectExecutionBackend>;
  choose: (projectId: string, backend: ProjectExecutionBackend) => void;
  show: (projectId: string, backend: ProjectExecutionBackend) => void;
  /** Forget a project's choice: its draft started a session. */
  reset: (projectId: string) => void;
}

export const usePlacementDraft = create<PlacementDraftState>()(
  persist(
    (set) => ({
      choices: {},
      shown: {},
      choose: (projectId, backend) =>
        set((s) => ({ choices: { ...s.choices, [projectId]: backend } })),
      show: (projectId, backend) =>
        set((s) =>
          s.shown[projectId] === backend ? s : { shown: { ...s.shown, [projectId]: backend } },
        ),
      reset: (projectId) =>
        set((s) => {
          const { [projectId]: _gone, ...rest } = s.choices;
          return { choices: rest };
        }),
    }),
    { name: "codeharden-placement-drafts", partialize: (s) => ({ choices: s.choices }) },
  ),
);

/** The place a project's draft starts in: the picker's choice, else the default it shows. */
export function draftPlacement(projectId: string): ProjectExecutionBackend | undefined {
  const { choices, shown } = usePlacementDraft.getState();
  return choices[projectId] ?? shown[projectId];
}

/**
 * The draft's place for its start request (one line in upstream's `buildStartRequest`). Nothing
 * when the picker never loaded: the server then starts the session where its project says.
 */
export function hardenPlacementRequest(
  projectId: string,
): Pick<StartSessionRequestInit, "hardenPlacement"> {
  const backend = draftPlacement(projectId);
  return backend ? { hardenPlacement: backend } : {};
}

/** Forget the draft's place once it started its session (one line in upstream's `useStartDraft`). */
export function resetPlacementDraft(projectId: string): void {
  usePlacementDraft.getState().reset(projectId);
}
