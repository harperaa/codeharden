import { createContext, useContext } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * The Dev preview's demo data (`docs/codeharden-dashboard.md`, "To look at it in Dev preview"):
 * whether this browser shows the seeded scenario instead of the server's (empty) Dashboard. Read
 * only when the server says it runs with the Fake provider (`DashboardRollup.devPreview`), so a
 * normal install never shows it, whatever this browser kept. The scenario itself is loaded on
 * demand (`demo-view.tsx`); nothing here imports it.
 */
export const DASHBOARD_DEMO_STORAGE_KEY = "codeharden.dashboard.demo.v1";

export const useDashboardDemo = create<{ on: boolean; set: (on: boolean) => void }>()(
  persist((set) => ({ on: false, set: (on) => set({ on }) }), {
    name: DASHBOARD_DEMO_STORAGE_KEY,
    version: 1,
  }),
);

/** `/dashboard?demo=1` asks for the demo data straight away. */
export function demoAskedInUrl(search: string = window.location.search): boolean {
  return new URLSearchParams(search).get("demo") === "1";
}

/** Inside the demo view: the confirm dialogs say nothing real will change. */
export const DashboardDemoContext = createContext(false);

export function useInDashboardDemo(): boolean {
  return useContext(DashboardDemoContext);
}
