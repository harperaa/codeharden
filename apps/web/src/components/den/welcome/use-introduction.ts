import type { Settings } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useClient } from "@/lib/api";
import { needsIntroduction } from "./once";
import { saveDen } from "./save";

/**
 * Whether the Den shows its introduction (§13): by itself on the first visit after setup, and
 * whenever it is asked for from the cog. Finishing it, skipping it and leaving the Den during it
 * all count as having seen it, on every device.
 */
export function useIntroduction(settings: Settings | undefined) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [on, setOn] = useState<boolean | null>(null);
  // Decided once per visit: what another device saves later doesn't end it halfway.
  if (on === null && settings) setOn(needsIntroduction(settings));
  return {
    on: on === true,
    replay: () => setOn(true),
    end: () => {
      setOn(false);
      if (settings?.den.introducedAt) return;
      saveDen(client, queryClient, { introducedAt: new Date().toISOString() }).catch(() => {});
    },
  };
}
