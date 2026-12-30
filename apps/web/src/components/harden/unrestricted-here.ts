import { useQuery } from "@tanstack/react-query";
import { NETWORK_KEY } from "@/components/settings/network-password";
import { useClient } from "@/lib/api";

/** What the permission pickers say on another device, in place of the level's own line. */
export const UNRESTRICTED_HERE = "Can only be chosen on the computer running CodeHarden.";

/**
 * Unrestricted is chosen on the computer running CodeHarden, and the server refuses it from a
 * paired device (`apps/server/src/harden/unrestricted-here.ts`). On such a device this returns the
 * line the pickers show with the level switched off; null at the computer itself.
 */
export function useUnrestrictedHere(): string | null {
  const client = useClient();
  const { data } = useQuery({
    queryKey: NETWORK_KEY,
    queryFn: () => client.network.status(),
    staleTime: 60_000,
    retry: false,
  });
  return data?.remote ? UNRESTRICTED_HERE : null;
}
