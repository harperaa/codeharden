import type {
  DashboardHistoryDays,
  DashboardItemKind,
  DashboardItemState,
  DashboardMeasure,
  DashboardStatKey,
} from "@codeden/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/** How the list is arranged. */
export type DashboardView = "project" | "all" | "priority" | "type" | "age";

/** A figure on a project line that filters that project's list (`running` doesn't). */
export type DashboardStatFilter = Exclude<DashboardStatKey, "running">;

export interface DashboardViewState {
  view: DashboardView;
  search: string;
  /** Empty: every type. */
  types: DashboardItemKind[];
  /** Empty: every state. */
  states: DashboardItemState[];
  needsYouOnly: boolean;
  /** Project lines folded shut (open by default). */
  folded: Record<string, boolean>;
  /** The figure each project's list is filtered to, if any. */
  stat: Record<string, DashboardStatFilter | null>;
  trendOpen: boolean;
  trendDays: DashboardHistoryDays;
  /** The project the trend shows; null: every project, added up. */
  trendProject: string | null;
  /** The measure shown on a phone, where the charts take turns. */
  trendMeasure: DashboardMeasure;
  setView(view: DashboardView): void;
  setSearch(search: string): void;
  toggleType(kind: DashboardItemKind): void;
  toggleState(state: DashboardItemState): void;
  setNeedsYouOnly(on: boolean): void;
  toggleFold(projectId: string): void;
  collapseAll(projectIds: string[]): void;
  expandAll(): void;
  /** Filter a project to a figure; the same figure again clears it. */
  toggleStat(projectId: string, stat: DashboardStatFilter): void;
  /** Clear search, type, state, "needs you only" and every project's figure. */
  resetFilters(): void;
  setTrendOpen(open: boolean): void;
  setTrendDays(days: DashboardHistoryDays): void;
  setTrendProject(projectId: string | null): void;
  setTrendMeasure(measure: DashboardMeasure): void;
}

const toggled = <T>(list: T[], value: T) =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

export const DASHBOARD_VIEW_STORAGE_KEY = "codeharden.dashboard.view.v1";

/** A phone-width screen (below Tailwind's `sm`). */
function narrowScreen(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 639px)").matches
    : false;
}

/** The page's view, filters, folds and trend, kept per browser. */
export const useDashboardView = create<DashboardViewState>()(
  persist(
    (set) => ({
      view: "project",
      search: "",
      types: [],
      states: [],
      needsYouOnly: false,
      folded: {},
      stat: {},
      // Open on a desktop; on a phone the trend starts folded, so the first row is on the first
      // screen (the person's own choice is kept after that).
      trendOpen: !narrowScreen(),
      trendDays: 30,
      trendProject: null,
      trendMeasure: "openPrs",
      setView: (view) => set({ view }),
      setSearch: (search) => set({ search }),
      toggleType: (kind) => set((s) => ({ types: toggled(s.types, kind) })),
      toggleState: (state) => set((s) => ({ states: toggled(s.states, state) })),
      setNeedsYouOnly: (needsYouOnly) => set({ needsYouOnly }),
      toggleFold: (id) => set((s) => ({ folded: { ...s.folded, [id]: !s.folded[id] } })),
      collapseAll: (ids) => set({ folded: Object.fromEntries(ids.map((id) => [id, true])) }),
      expandAll: () => set({ folded: {} }),
      toggleStat: (id, stat) =>
        set((s) => ({
          stat: { ...s.stat, [id]: s.stat[id] === stat ? null : stat },
          // Filtering a folded project opens it, so the filter shows.
          folded: { ...s.folded, [id]: false },
        })),
      resetFilters: () => set({ search: "", types: [], states: [], needsYouOnly: false, stat: {} }),
      setTrendOpen: (trendOpen) => set({ trendOpen }),
      setTrendDays: (trendDays) => set({ trendDays }),
      setTrendProject: (trendProject) => set({ trendProject }),
      setTrendMeasure: (trendMeasure) => set({ trendMeasure }),
    }),
    { name: DASHBOARD_VIEW_STORAGE_KEY, version: 1 },
  ),
);

/** Whether any filter is set (for "Reset filters" and the "no items match" state). */
export function filtersActive(
  s: Pick<DashboardViewState, "search" | "types" | "states" | "needsYouOnly" | "stat">,
): boolean {
  return (
    s.search.trim() !== "" ||
    s.types.length > 0 ||
    s.states.length > 0 ||
    s.needsYouOnly ||
    Object.values(s.stat).some((v) => v !== null && v !== undefined)
  );
}
