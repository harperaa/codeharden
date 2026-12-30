import type { AutonomyMode } from "@codeden/contracts";
import { create } from "zustand";

/**
 * The mode somebody was just asked to switch one project to (the Den's tutorial does): its button
 * says so (`data-asked`), and no other project's does.
 */
interface AskedMode {
  projectId: string | null;
  mode: AutonomyMode | null;
}
export const useAskedModeStore = create<AskedMode>()(() => ({ projectId: null, mode: null }));

/** The mode that is asked for this project; null for any other. */
export const useAskedMode = (projectId: string): AutonomyMode | null =>
  useAskedModeStore((s) => (s.projectId === projectId ? s.mode : null));
