import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useClient } from "./api";
import { BUSY_REFRESH_MS } from "./factory";
import { onPageHidden, pageHidden, usePageHidden } from "./page-hidden";
import { onLiveEvent } from "./realtime";

export const denKey = ["factory", "den"] as const;

/**
 * What can change the Den's snapshot: the factories themselves, the sessions that work for them
 * (an agent starts, ends or waits) and the inbox items those raise.
 */
const DEN_EVENTS = new Set<string>([
  "factory.loop.updated",
  "factory.item.updated",
  "factory.request.recorded",
  "project.updated",
  "project.archived",
  "settings.updated",
  "session.created",
  "session.updated",
  "inbox.created",
  "inbox.updated",
]);
/** A burst of events is one read, this long after its first. */
const SETTLE_MS = 150;
/** And under a steady stream there is one read in this long. */
const EVERY_MS = 1_000;
/** No answer after this long counts as none, so an old picture never passes for a current one. */
const NO_ANSWER_MS = 15_000;
/** While it can't be read it is tried again this often. */
const RETRY_MS = 5_000;

/** The same promise, or a refusal once it has taken too long. */
function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("CodeDen didn't answer in time.")), NO_ANSWER_MS);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/**
 * Every factory project's work today (`GET /api/den`, §13), read again after the events that can
 * change it, and now and then for the spend, which moves without one. A hidden page asks nothing
 * and reads once when it is looked at again. When it can't be read the last answer stays, with
 * `isError`, until one gets through. It is never kept after the Den closes: opening it shows what
 * is true then, not what changed since the last visit.
 */
export function useDen() {
  const client = useClient();
  const queryClient = useQueryClient();
  const hidden = usePageHidden();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const read = () => {
      timer = undefined;
      last = Date.now();
      void queryClient.invalidateQueries({ queryKey: denKey });
    };
    const off = onLiveEvent((env) => {
      if (pageHidden() || timer !== undefined || !DEN_EVENTS.has(env.type)) return;
      timer = setTimeout(read, Math.max(SETTLE_MS, last + EVERY_MS - Date.now()));
    });
    const offHidden = onPageHidden(() => {
      clearTimeout(timer);
      timer = undefined;
      if (!pageHidden()) read();
    });
    return () => {
      off();
      offHidden();
      clearTimeout(timer);
    };
  }, [queryClient]);
  return useQuery({
    queryKey: denKey,
    queryFn: () => inTime(client.getDen()),
    gcTime: 0,
    refetchInterval: ({ state }) =>
      !hidden && (state.status === "error" ? RETRY_MS : BUSY_REFRESH_MS),
  });
}
