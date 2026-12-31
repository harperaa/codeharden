import { TRANSCRIPT_SEARCH_MAX_LIMIT, type TranscriptSearchHit } from "@codeden/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useClient } from "@/lib/api";
import { useDebouncedValue } from "@/lib/search";

const PAGE = TRANSCRIPT_SEARCH_MAX_LIMIT;

/**
 * "3 of 17", or "3 of 100+" while the server has more than is loaded: never a total that isn't
 * known.
 */
export function findCount(at: number, loaded: number, hasMore: boolean): string {
  return `${at + 1} of ${loaded}${hasMore ? "+" : ""}`;
}

export interface FindMatches {
  /** The match to show, or undefined while there is none. */
  hit: TranscriptSearchHit | undefined;
  /** Grows with every step, so going to the only match again still goes there. */
  steps: number;
  /** "3 of 17", or null without a match. */
  count: string | null;
  /** The search has ended without a match. */
  none: boolean;
  searching: boolean;
  error: Error | null;
  /** The match before this one in time (they are newest first), loading the next page for it. */
  older: () => void;
  newer: () => void;
}

/**
 * The matches for `q` in one session, newest first, and the one being looked at (the newest to
 * begin with). A search is done once per query, so messages that arrive meanwhile don't renumber
 * the matches; typing the query again searches again.
 */
export function useFindMatches(sessionId: string, q: string, debounceMs = 200): FindMatches {
  const client = useClient();
  const typed = q.trim();
  const settled = useDebouncedValue(typed, debounceMs);
  const [place, setPlace] = useState({ q: "", at: 0, steps: 0 });
  // A new query starts at its newest match.
  const { at, steps } = place.q === settled ? place : { at: 0, steps: 0 };

  const query = useInfiniteQuery({
    queryKey: ["search", "session", sessionId, settled],
    queryFn: ({ pageParam }) =>
      client.searchTranscripts({ q: settled, sessionId, limit: PAGE, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: settled !== "",
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const { fetchNextPage, isFetching } = query;
  const hits = query.data?.pages.flatMap((p) => p.hits) ?? [];
  const loaded = hits.length;
  const hasMore = Boolean(query.hasNextPage);
  const failed = query.isError;

  // The server looks at a bounded number of items per request, so a page can be short, or even
  // empty, with more to come: go on until there is a full page, or the match that was asked for.
  const wanted = loaded < Math.max(PAGE, at + 1);
  const pages = query.data?.pages.length ?? 0;
  // `pages` too: a page that answers at once can arrive without a render that says it's fetching.
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again after every page.
  useEffect(() => {
    if (wanted && hasMore && !isFetching && !failed) void fetchNextPage();
  }, [wanted, hasMore, isFetching, failed, fetchNextPage, pages]);

  const waiting = at >= loaded && hasMore && !failed;
  // Past the last one there was nothing more: round to the first. After an error, stay.
  const shown = at < loaded ? at : failed ? loaded - 1 : 0;
  const go = (to: number) => setPlace({ q: settled, at: to, steps: steps + 1 });

  const ready = typed === settled && loaded > 0;
  return {
    hit: ready && !waiting ? hits[shown] : undefined,
    steps,
    count: ready && !waiting ? findCount(shown, loaded, hasMore) : null,
    none: typed !== "" && typed === settled && query.isSuccess && loaded === 0 && !hasMore,
    searching: typed !== "" && (typed !== settled || waiting || (isFetching && loaded === 0)),
    error: query.error,
    older: () => {
      if (failed && loaded === 0 && typed === settled) return void query.refetch();
      if (!ready || waiting) return;
      if (shown + 1 < loaded) return go(shown + 1);
      if (!hasMore) return go(0);
      go(loaded);
      // The one above doesn't run after an error: stepping is how to try again.
      if (failed && !isFetching) void fetchNextPage();
    },
    newer: () => {
      if (!ready || waiting) return;
      if (shown > 0) return go(shown - 1);
      // The oldest match isn't known while there are more.
      if (!hasMore) go(loaded - 1);
    },
  };
}
