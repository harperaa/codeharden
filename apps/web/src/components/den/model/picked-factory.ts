import type { Project } from "@codeden/contracts";
import { create } from "zustand";

interface Picked {
  projectId: string | null;
  /** The factories there were when a person chose; one that came since is what they are about now. */
  among: readonly string[] | null;
}

/**
 * The factory whose settings the cog's panel shows: kept while the panel changes level, and when it
 * closes. On its own, so the Den's page can choose one without loading the settings themselves.
 */
export const usePicked = create<Picked>()(() => ({ projectId: null, among: null }));

const newest = (projects: readonly Project[]): Project | undefined =>
  projects.reduce<Project | undefined>(
    (best, p) => (best && best.createdAt >= p.createdAt ? best : p),
    undefined,
  );

/** The chosen one of these factories; without a choice the newest that runs. */
export function pickedOf(
  factories: readonly Project[],
  { projectId, among }: Picked,
): Project | undefined {
  const added = among ? newest(factories.filter((p) => !among.includes(p.id))) : undefined;
  return (
    added ??
    factories.find((p) => p.id === projectId) ??
    newest(factories.filter((p) => !p.killSwitch)) ??
    newest(factories)
  );
}
