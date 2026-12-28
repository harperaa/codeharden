import type {
  CloudBackendId,
  CloudBackendSettings,
  HardenSandboxesSettingsView,
  HardenSandboxProjectSettings,
  SetHardenSandboxesSettings,
} from "@codeden/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { appliedText } from "./applied-text";

/** The Sandboxes page's queries. */
export const sandboxesKey = ["harden-sandboxes"] as const;
export const sandboxSettingsKey = [...sandboxesKey, "settings"] as const;
export const sandboxStatusKey = [...sandboxesKey, "status"] as const;
export const liveSandboxesKey = [...sandboxesKey, "live"] as const;

export function useSandboxSettings() {
  const client = useClient();
  return useQuery({
    queryKey: sandboxSettingsKey,
    queryFn: () => client.hardenSandboxes.settings(),
  });
}

export function useSandboxStatus() {
  const client = useClient();
  return useQuery({ queryKey: sandboxStatusKey, queryFn: () => client.hardenSandboxes.status() });
}

export function useLiveSandboxes() {
  const client = useClient();
  return useQuery({
    queryKey: liveSandboxesKey,
    queryFn: () => client.hardenSandboxes.sandboxes(),
    refetchInterval: 15_000,
  });
}

/** What the page sends to save: every backend's and every project's settings as shown. */
export function requestOf(view: HardenSandboxesSettingsView): SetHardenSandboxesSettings {
  return {
    defaultBackend: view.defaultBackend,
    backends: Object.fromEntries(view.backends.map((b) => [b.backend, b.settings])),
    projects: Object.fromEntries(view.projects.map((p) => [p.projectId, p.settings])),
  };
}

/**
 * Saving the settings. The page shows a change at once, and saves go out one at a time, in the
 * order they were made, each with every change before it. An answer replaces what the page shows
 * only when no newer change is waiting (another device's refusal then puts back what the server
 * has, with the reason), so an earlier save's answer never brings back values a later change
 * replaced. A change to a backend's settings can change its state, so its status is asked again.
 */
export function useSaveSandboxSettings() {
  const client = useClient();
  const queryClient = useQueryClient();
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  const [waiting, setWaiting] = useState(0);
  const save = async (next: HardenSandboxesSettingsView, change: number) => {
    try {
      const view = await client.hardenSandboxes.saveSettings(requestOf(next));
      if (change === latest.current) queryClient.setQueryData(sandboxSettingsKey, view);
      void queryClient.invalidateQueries({ queryKey: sandboxStatusKey });
      // A changed network reaches that backend's sandboxes at once (C8): say what it did.
      const applied = appliedText(view.applied);
      if (applied) {
        const failed = (view.applied?.failed.length ?? 0) > 0;
        (failed ? toast.warning : toast.success)("Network updated", { description: applied });
        if (view.applied?.failed.some((f) => f.stopped)) {
          void queryClient.invalidateQueries({ queryKey: liveSandboxesKey });
        }
      }
    } catch (e) {
      toast.error("Setting not saved", { description: (e as Error).message });
      if (change === latest.current) {
        void queryClient.invalidateQueries({ queryKey: sandboxSettingsKey });
      }
    } finally {
      setWaiting((n) => n - 1);
    }
  };
  const apply = (change: (view: HardenSandboxesSettingsView) => HardenSandboxesSettingsView) => {
    const current = queryClient.getQueryData<HardenSandboxesSettingsView>(sandboxSettingsKey);
    if (!current) return;
    const next = change(current);
    queryClient.setQueryData(sandboxSettingsKey, next);
    const number = ++latest.current;
    setWaiting((n) => n + 1);
    queue.current = queue.current.then(() => save(next, number));
  };
  return {
    pending: waiting > 0,
    setDefault: (backend: HardenSandboxesSettingsView["defaultBackend"]) =>
      apply((v) => ({ ...v, defaultBackend: backend })),
    setBackend: (id: CloudBackendId, patch: Partial<CloudBackendSettings>) =>
      apply((v) => ({
        ...v,
        backends: v.backends.map((b) =>
          b.backend === id ? { ...b, settings: { ...b.settings, ...patch } } : b,
        ),
      })),
    setProject: (projectId: string, patch: Partial<HardenSandboxProjectSettings>) =>
      apply((v) => ({
        ...v,
        projects: v.projects.map((p) =>
          p.projectId === projectId ? { ...p, settings: { ...p.settings, ...patch } } : p,
        ),
      })),
  };
}

/** "2 h", "1 d", "20 min": how long ago `since` was. */
export function age(since: string | null, now = Date.now()): string {
  if (!since) return "—";
  return span(now - Date.parse(since));
}

/** "just now", "5 min ago": when a backend was last checked. */
export function checkedAgo(at: string, now = Date.now()): string {
  return now - Date.parse(at) < 60_000 ? "just now" : `${age(at, now)} ago`;
}

/** "21 h 40 min": how long until `until`; "—" without one or once it passed. */
export function timeLeft(until: string | null, now = Date.now()): string {
  if (!until) return "—";
  const ms = Date.parse(until) - now;
  if (ms <= 0) return "—";
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} min`;
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}

function span(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** Memory as the page shows it: "4 GB", "512 MB". */
export function memory(mb: number): string {
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`;
}
