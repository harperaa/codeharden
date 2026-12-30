import type { DenNeed, DenState } from "../../model/engine";

/**
 * What waits on the person, in the order it is put to them: how to stop, then what the
 * conversation has asked and is still open, then the needs of work nobody has asked about yet.
 */
export function openNeeds({ messages, works }: DenState): DenNeed[] {
  const asked = messages.flatMap(({ need, answered }) => (need && answered === null ? [need] : []));
  const stop = asked.findLast((need) => need.kind === "stop");
  const ofWork = works
    .filter((work) => work.need !== null)
    .sort((a, b) => (a.trail.at(-1)?.from ?? 0) - (b.trail.at(-1)?.from ?? 0))
    .flatMap((work) => work.need ?? []);
  const all = [...(stop ? [stop] : []), ...asked.filter((need) => need.kind !== "stop"), ...ofWork];
  return all.filter((need, i) => all.findIndex((other) => other.id === need.id) === i);
}

/** Its content is still being read: it counts, but it isn't asked yet. */
export const isLoading = (need: DenNeed): boolean => "loading" in need && need.loading === true;

/** It was asked and put off: it still waits, and it isn't asked again by itself. */
export const isPutOff = ({ messages }: DenState, need: DenNeed): boolean => {
  const asked = messages.filter((message) => message.need?.id === need.id);
  return asked.length > 0 && asked.every((message) => message.answered !== null);
};
