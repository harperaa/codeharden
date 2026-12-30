import { stillRunningInboxId } from "@codeden/contracts";
import { useSnapshotData } from "@/lib/queries";

/** Whether an agent of this factory didn't stop, however CodeDen tried: an open inbox item says so. */
export const useStopStuck = (projectId: string): boolean =>
  useSnapshotData((s) => s.inbox.some((i) => i.id === stillRunningInboxId(projectId)), false);
