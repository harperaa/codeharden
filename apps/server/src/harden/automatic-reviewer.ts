/**
 * Who reviews when the reviewer is left on Automatic (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 * Upstream 0.15 on: the agent that built the change. CodeHarden keeps what Automatic meant before:
 * a provider other than the builder's while one can take work, for a more independent review, and
 * the builder's own only when there is no other. Pure, and by shape, so it builds on both sides of
 * that sync. What people read about it is `HARDEN_AUTOMATIC_REVIEWER` in the contracts.
 */

interface ReviewersShape {
  author: { provider: string | null };
  /** Providers that can take new work now. */
  available: readonly string[];
  /** Providers that can't, and why. */
  unavailable: ReadonlyArray<{ provider: string; reason: string; until: string | null }>;
}

/**
 * `on`: the other provider that reviews, with its default model. `instead_of`: the other provider
 * can't work now, so the settings' fallback decides (`reviewerFallback`). Null: there is no other
 * provider, so the review is the builder's own, in a session of its own.
 *
 * `order` is tried first; `isAbsent` tells a provider the person doesn't have or has turned off,
 * which nothing waits for.
 */
export function hardenAutomaticReviewer(
  { author, available, unavailable }: ReviewersShape,
  order: readonly string[],
  isAbsent: (why: { reason: string; until: string | null }) => boolean,
): { on: string } | { instead_of: string } | null {
  const others = available.filter((id) => id !== author.provider);
  const on = [...order, ...others].find((id) => others.includes(id));
  if (on) return { on };
  const blocked = unavailable.find((u) => u.provider !== author.provider && !isAbsent(u));
  return blocked ? { instead_of: blocked.provider } : null;
}
