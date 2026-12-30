import type { DenSettings, Snapshot } from "@codeden/contracts";
import type { QueryClient } from "@tanstack/react-query";
import type { CodeDenClient } from "@/lib/api";
import { snapshotKey } from "@/lib/queries";

/** Saves some of the Den's settings, and shows them at once: the page opened next already knows. */
export async function saveDen(
  client: CodeDenClient,
  queryClient: QueryClient,
  den: Partial<DenSettings>,
): Promise<void> {
  queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
    s ? { ...s, settings: { ...s.settings, den: { ...s.settings.den, ...den } } } : s,
  );
  await client.updateSettings({ den });
}
