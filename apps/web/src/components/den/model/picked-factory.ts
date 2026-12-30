import { create } from "zustand";

/**
 * The factory whose settings the cog's panel shows: kept while the panel changes level, and when it
 * closes. On its own, so the Den's page can choose one without loading the settings themselves.
 */
export const usePicked = create<{ projectId: string | null }>()(() => ({ projectId: null }));
