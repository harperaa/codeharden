import type { FactoryTuning, ModelSpeed, ReasoningEffort } from "@codeden/contracts";
import { hardenAutomaticReviewer } from "../../harden/automatic-reviewer";
import {
  earliestUntil,
  isAbsent,
  type Unavailable,
  unavailableText,
  untilText,
} from "./availability";

/**
 * Which provider and model run a review (§10.1, Review). Pure: the caller passes the providers
 * available now and why the others aren't.
 */

/** Providers tried first where any available one may review. */
const REVIEW_ORDER = ["codex", "claude"];

export interface ReviewerChoice {
  wait: false;
  provider: string;
  /** Null: the provider's default model. */
  model: string | null;
  /**
   * The reasoning effort the settings ask for (`reviewerEffort`) on the chosen provider; null:
   * the default, and always under `auto` or on a fallback.
   */
  effort: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** Chosen for reviews: what it leaves open is the provider's default (`AgentWanted.own`). */
  own?: boolean;
  /** Why the review doesn't run where the settings ask (a fallback). */
  note: string | null;
}

/** No provider the settings allow is available: the review waits, with the item note. */
export interface ReviewerWait {
  wait: true;
  note: string;
  /** The provider it waits for; null: any, while none can take work. */
  provider: string | null;
}

export interface ReviewerInput {
  /** The builder's provider and model (null when not known). */
  author: { provider: string | null; model: string | null };
  tuning: Pick<
    FactoryTuning,
    "reviewerProvider" | "reviewerModel" | "reviewerEffort" | "reviewerSpeed" | "reviewerFallback"
  >;
  /** Providers that can take new work now. */
  available: readonly string[];
  /** Providers the runner offers that can't, and why. */
  unavailable: ReadonlyArray<{ provider: string } & Unavailable>;
  /** A provider's name for notes. */
  name?: (id: string) => string;
}

/**
 * The configured reviewer when it is available. `auto` is another provider than the builder's
 * while one can take work (CodeHarden, `harden/automatic-reviewer.ts`), else the agent that built
 * the change, in a session of its own: one provider is enough. When the wanted provider
 * is unavailable, the `reviewerFallback` decides: the builder's provider and model, any available
 * provider, or waiting. It never moves on to whatever else happens to be installed by itself:
 * with the builder's out of action too, the review waits for either. With nothing available at
 * all, it waits as well.
 */
export function pickReviewer(input: ReviewerInput): ReviewerChoice | ReviewerWait {
  const { author, tuning, available } = input;
  if (available.length === 0) {
    const until = earliestUntil(input.unavailable);
    const note = `Waiting: no review provider available${untilText(until)}`;
    return { wait: true, note, provider: null };
  }
  if (tuning.reviewerProvider !== "auto") {
    const wanted = tuning.reviewerProvider;
    if (!available.includes(wanted)) return fallback(input, wanted);
    return {
      wait: false,
      provider: wanted,
      model: tuning.reviewerModel,
      effort: tuning.reviewerEffort,
      speed: tuning.reviewerSpeed,
      own: true,
      note: null,
    };
  }
  // CodeHarden: another provider than the builder's first, for a more independent review.
  const other = hardenAutomaticReviewer(input, REVIEW_ORDER, isAbsent);
  if (other && "on" in other)
    return { wait: false, provider: other.on, model: null, effort: null, note: null };
  if (other) return fallback(input, other.instead_of);
  // Nobody knows who built it: whoever is there reviews.
  const { provider = null, model } = author.provider
    ? author
    : { provider: available[0] ?? null, model: null };
  if (!provider || !available.includes(provider)) return fallback(input, provider ?? "");
  return { wait: false, provider, model, effort: null, note: null };
}

/** `wanted` can't review now: what the settings say to do instead. */
function fallback(input: ReviewerInput, wanted: string): ReviewerChoice | ReviewerWait {
  const { author, available, unavailable } = input;
  const name = input.name ?? ((id: string) => id);
  const why = (id: string) => unavailable.find((u) => u.provider === id);
  const reason = unavailableText(
    name(wanted),
    why(wanted) ?? { reason: "not available", until: null },
  );
  const mode = input.tuning.reviewerFallback;
  if (mode === "wait") return { wait: true, note: `Waiting: ${reason}`, provider: wanted };
  if (mode === "builder" && author.provider) {
    if (available.includes(author.provider)) {
      return {
        wait: false,
        provider: author.provider,
        model: author.model,
        effort: null,
        note: `${reason}; the review ran on the builder's provider (${name(author.provider)}) in a fresh session.`,
      };
    }
    const own = why(author.provider);
    if (own && !isAbsent(own)) {
      const both =
        wanted === author.provider ? "" : `, and ${unavailableText(name(author.provider), own)}`;
      return { wait: true, note: `Waiting: ${reason}${both}`, provider: author.provider };
    }
  }
  // `any`, or the builder's provider isn't there any more.
  const other =
    [...REVIEW_ORDER, ...available].find((p) => available.includes(p) && p !== author.provider) ??
    (available[0] as string);
  return {
    wait: false,
    provider: other,
    model: other === author.provider ? author.model : null,
    effort: null,
    note: `${reason}; the review ran on ${name(other)}.`,
  };
}
