import type { DenMessage, DenNeed, DenState } from "../../model/engine";

/** Words of whom one talks to. What the Den says itself has no Markdown, and is there at once. */
export const isReply = ({ from, markdown, streaming, guide }: DenMessage): boolean =>
  from === "den" && (markdown !== undefined || streaming || guide === true);

/**
 * What waits on the person, in the order it is put to them: how to stop, then what the
 * conversation has asked and is still open, then the needs of work, and last what whom they talk
 * to has asked and they put off, which nothing else shows.
 */
export function openNeeds(state: DenState): DenNeed[] {
  const { messages, works } = state;
  const asked = messages.flatMap(({ need, answered }) => (need && answered === null ? [need] : []));
  const stop = asked.findLast((need) => need.kind === "stop");
  const ofWork = works
    .filter((work) => work.need !== null)
    .sort((a, b) => (a.trail.at(-1)?.from ?? 0) - (b.trail.at(-1)?.from ?? 0))
    .flatMap((work) => work.need ?? []);
  const known = unique([
    ...(stop ? [stop] : []),
    ...asked.filter((need) => need.kind !== "stop"),
    ...ofWork,
  ]);
  return [...known, ...putOff(state, known)];
}

const unique = (needs: DenNeed[]) =>
  needs.filter((need, i) => needs.findIndex((other) => other.id === need.id) === i);

/** Only as many as are still counted: one that was settled somewhere else waits no more. */
function putOff({ messages, today }: DenState, known: readonly DenNeed[]): DenNeed[] {
  const later = messages.flatMap(({ need, answered }) => {
    const option = need?.options.find(({ id }) => id === "later");
    return need && option && option.label === answered && need.workId === null ? [need] : [];
  });
  const counted = known.filter(({ kind }) => kind !== "stop").length;
  return unique(later)
    .filter((need) => !known.some(({ id }) => id === need.id))
    .slice(0, Math.max(0, today.needsYou - counted));
}

/** Its content is still being read: it counts, but it isn't asked yet. */
export const isLoading = (need: DenNeed): boolean => "loading" in need && need.loading === true;

/**
 * Whether the conversation asks it now. One thing is asked at a time, and one that was talked past
 * is asked again once the reply can have been read: until then its answers would take the place of
 * that reply, and words meant for the reply would settle it.
 */
export function isAsked({ messages }: DenState, need: DenNeed): boolean {
  const at = messages.findLastIndex((message) => message.need?.id === need.id);
  if (at < 0 || messages[at]?.answered !== null) return false;
  const after = messages.slice(at + 1);
  const said = after.findIndex(({ from }) => from === "you");
  return said < 0 || !after.slice(said).some(isReply);
}
