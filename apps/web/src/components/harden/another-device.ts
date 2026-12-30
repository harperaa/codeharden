import type { GithubPrDetails } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { NETWORK_KEY } from "@/components/settings/network-password";
import { useClient } from "@/lib/api";

/** Whether this is a paired device, not the computer running CodeHarden. */
export function useAnotherDevice(): boolean {
  const client = useClient();
  const { data } = useQuery({
    queryKey: NETWORK_KEY,
    queryFn: () => client.network.status(),
    staleTime: 60_000,
    retry: false,
  });
  return data?.remote ?? false;
}

/** What stands in place of Merge, Close and Undo on another device. */
export const LOCAL_WORK_HERE = "Merge, close or undo it on the computer running CodeHarden.";

/**
 * A pull request kept on this computer is decided there, and the server takes it from nowhere else
 * (`apps/server/src/harden/this-computer.ts`). On another device this returns the line that stands
 * in place of its buttons; null where they work, and when there is nothing left to decide.
 */
export function useLocalWorkHere(
  pr: Pick<GithubPrDetails, "local" | "state"> | undefined,
): string | null {
  const isElsewhere = useAnotherDevice();
  if (!isElsewhere || !pr?.local || pr.local.undoneSha || pr.state === "closed") return null;
  return LOCAL_WORK_HERE;
}
