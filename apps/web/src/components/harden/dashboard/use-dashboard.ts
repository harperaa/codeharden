import type {
  DashboardActionRequest,
  DashboardHistoryDays,
  DashboardRollup,
  DashboardSettings,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { onLiveEvent } from "@/lib/realtime";

export const dashboardKey = ["harden-dashboard"] as const;

/** Events after which what waits on you may have changed. */
export function dashboardEventMatters(type: string): boolean {
  return (
    type.startsWith("inbox.") ||
    type.startsWith("pr.") ||
    type.startsWith("issue.") ||
    type.startsWith("factory.") ||
    type === "review.submitted" ||
    type === "github.synced" ||
    type === "session.created" ||
    type === "session.updated" ||
    type === "project.created" ||
    type === "project.updated"
  );
}

/**
 * What a live event asks for again: the list, the count and the Verification badge, never the
 * trend (days, not seconds). Verification has no live events of its own: its runs start and end
 * on pull request events and its reviewers and fix rounds are sessions, all of which match.
 */
export const LIVE_KEYS = [
  [...dashboardKey, "rollup"],
  [...dashboardKey, "count"],
  [...dashboardKey, "verification-active"],
] as const;

/** Ask again soon after the events that matter, at most once every `waitMs`. */
export function useDashboardLive(waitMs = 3_000): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onLiveEvent((env) => {
      if (!dashboardEventMatters(env.type) || timer) return;
      timer = setTimeout(() => {
        timer = null;
        for (const queryKey of LIVE_KEYS) void queryClient.invalidateQueries({ queryKey });
      }, waitMs);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [queryClient, waitMs]);
}

/** The rollup: asked again every 5 s while a brief is on its way, otherwise every minute. */
export function useDashboardRollup() {
  const client = useClient();
  return useQuery({
    queryKey: [...dashboardKey, "rollup"],
    queryFn: () => client.dashboard.rollup(),
    refetchInterval: (query) =>
      (query.state.data as DashboardRollup | undefined)?.items.some((i) => i.pending)
        ? 5_000
        : 60_000,
    retry: false,
  });
}

/** The sidebar's count: cheap, every minute and after the events that matter. */
export function useDashboardCount() {
  const client = useClient();
  return useQuery({
    queryKey: [...dashboardKey, "count"],
    queryFn: () => client.dashboard.count(),
    refetchInterval: 60_000,
    retry: false,
  });
}

/** The sidebar's Verification badge: pull requests in verification now, as the count is asked. */
export function useVerificationActiveCount() {
  const client = useClient();
  return useQuery({
    queryKey: [...dashboardKey, "verification-active"],
    queryFn: () => client.dashboard.verificationActiveCount(),
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useDashboardHistory(days: DashboardHistoryDays, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: [...dashboardKey, "history", days],
    queryFn: () => client.dashboard.history(days),
    enabled,
    // Days, not seconds: asked again every five minutes, not on every live event.
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Run one action; the list is asked again whatever the answer. */
export function useDashboardAction() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: DashboardActionRequest) => client.dashboard.act(req),
    onSuccess: (res) => toast.success(res.message),
    onError: (error) => toast.error("Not done", { description: reason(error) }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: dashboardKey }),
  });
}

/** Summaries on or off, and the daily cap. */
export function useDashboardSettings() {
  const client = useClient();
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: [...dashboardKey, "settings"],
    queryFn: () => client.dashboard.settings(),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (next: DashboardSettings) => client.dashboard.setSettings(next),
    // The saved settings are what the next change starts from, not the copy read before.
    onSuccess: (saved) => queryClient.setQueryData([...dashboardKey, "settings"], saved),
    onError: (error) => toast.error("Settings not saved", { description: reason(error) }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: dashboardKey }),
  });
  const refresh = useMutation({
    mutationFn: (itemId?: string) => client.dashboard.refresh(itemId),
    onSuccess: () => toast.success("The brief will be written again"),
    onError: (error) => toast.error("Couldn't refresh", { description: reason(error) }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: dashboardKey }),
  });
  return { settings, save, refresh };
}
