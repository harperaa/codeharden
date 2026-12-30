import type { DenSnapshot, InboxItem, SessionSnapshot } from "@codeden/contracts";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { useSnapshotData } from "@/lib/queries";
import { askedOf } from "./asks";
import type { OpenRequest, OpenSpec } from "./needs";

const noInbox: InboxItem[] = [];

/**
 * The questions and approvals the Den can ask about, each with the transcript item behind it: the
 * inbox names the item, and only the item has the choices and exactly what would be approved.
 */
export function useOpenRequests(sessionIds: readonly string[]): OpenRequest[] {
  const client = useClient();
  const inbox = useSnapshotData((s) => s.inbox, noInbox);
  const key = [...sessionIds].sort().join("\n");
  const asked = useMemo(() => askedOf(inbox, new Set(key.split("\n"))), [inbox, key]);
  const found = useQueries({
    queries: asked.map((i) => ({
      queryKey: ["den-request", i.id, i.itemId] as const,
      queryFn: async () => {
        const { items } = await client.getSessionSnapshot(i.sessionId ?? "", {
          turns: 1,
          ...(i.itemId ? { item: i.itemId } : {}),
        });
        const at = items.findIndex((r) => r.item.id === i.itemId);
        const item = items[at]?.item;
        if (item?.kind !== "approval_request" && item?.kind !== "user_question") return null;
        // Answered since: the inbox says so in a moment.
        if (item.status !== "in_progress") return null;
        const isPlan = item.kind === "approval_request" && item.action === "plan";
        return { item, plan: isPlan ? planBefore(items, at) : null };
      },
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });
  // Rebuilt only when an answer arrived, so what depends on it doesn't run on every render.
  const states = found.map((f) => `${f.dataUpdatedAt}:${f.isError}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `states` stands for `found`, which is a new array every render.
  return useMemo(
    () =>
      asked.map((i, at) => ({
        inbox: i,
        item: found[at]?.data?.item ?? null,
        plan: found[at]?.data?.plan ?? null,
        failed: found[at]?.isError === true || found[at]?.data === null,
      })),
    [asked, states],
  );
}

type Items = SessionSnapshot["items"];

/** The plan that is approved at `at`: the last one before it in the same turn. */
function planBefore(items: Items, at: number): string | null {
  const { threadId, turnId } = items[at] as Items[number];
  const plan = items
    .slice(0, at)
    .findLast(
      (r) => r.item.kind === "plan" && r.threadId === threadId && r.turnId === turnId,
    )?.item;
  return plan?.kind === "plan" ? plan.text : null;
}

/** The specs that wait for approval, by item id; null for one that couldn't be read. */
export function useOpenSpecs(snapshot: DenSnapshot | undefined): Map<string, OpenSpec | null> {
  const client = useClient();
  const waiting = useMemo(
    () => snapshot?.items.filter((i) => i.need?.kind === "approve_spec") ?? [],
    [snapshot],
  );
  const found = useQueries({
    queries: waiting.map((i) => ({
      queryKey: factoryKeys.item(i.projectId, i.id),
      queryFn: () => client.factory.item(i.projectId, i.id),
    })),
  });
  const states = found.map((f) => `${f.dataUpdatedAt}:${f.isError}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `states` stands for `found`, which is a new array every render.
  return useMemo(() => {
    const specs = new Map<string, OpenSpec | null>();
    waiting.forEach((i, at) => {
      const item = found[at]?.data?.item;
      const approval = item?.specApproval;
      if (item?.investigation && approval?.state === "pending") {
        const { summary, details } = item.investigation;
        const criteria = item.acceptanceCriteria;
        specs.set(i.id, { version: approval.requestedAt, summary, details, criteria });
      } else if (item || found[at]?.isError) specs.set(i.id, null);
    });
    return specs;
  }, [waiting, states]);
}
