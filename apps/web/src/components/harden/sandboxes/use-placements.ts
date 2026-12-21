import type { Session } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useClient } from "@/lib/api";

/** Query keys of the picker's data, so a change to where sessions start refreshes both. */
export const placementKeys = {
  all: ["harden", "placements"] as const,
  draft: (projectId: string, provider: string | null) =>
    ["harden", "placements", "draft", projectId, provider] as const,
  session: (sessionId: string) => ["harden", "placements", "session", sessionId] as const,
};

/** The places a new session of the project can run, for its provider. */
export function useDraftPlacements(projectId: string, provider: string | null) {
  const client = useClient();
  return useQuery({
    queryKey: placementKeys.draft(projectId, provider),
    queryFn: () =>
      client.hardenSandboxes.placements({ projectId, ...(provider ? { provider } : {}) }),
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Where an agent session runs, and the places for its project's next sessions; asked again every
 * minute while shown, so the time left and the state follow the run.
 */
export function useSessionPlacement(session: Pick<Session, "id" | "role">) {
  const client = useClient();
  return useQuery({
    queryKey: placementKeys.session(session.id),
    queryFn: () => client.hardenSandboxes.sessionPlacement(session.id),
    enabled: session.role === "agent",
    staleTime: 30_000,
    // Asked often while its start places it, so the picker doesn't say "not started" for a minute.
    refetchInterval: (q) => (q.state.data?.place.status === "pending" ? 2_000 : 60_000),
    retry: false,
  });
}

/** The time now, for "time left", moving on every minute while shown. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
