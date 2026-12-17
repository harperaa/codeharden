import type { InboxItem } from "@codeden/contracts";

/**
 * The count for the app icon badge: the open inbox items, or null while the snapshot hasn't
 * loaded. Null means "send nothing": a 0 then would clear the count the desktop app's main
 * process already set from the server, until the snapshot arrives.
 */
export function badgeCount(
  snapshot: { inbox: ReadonlyArray<Pick<InboxItem, "status">> } | undefined,
): number | null {
  if (!snapshot) return null;
  return snapshot.inbox.filter((i) => i.status === "open").length;
}
