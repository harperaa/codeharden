import type { DenWork } from "../../../model/engine";

/** A phrase that is unfolded into more language, and how far into its list. */
export interface Opened {
  id: string;
  projectId?: string;
  from?: number;
}

/** What the reader is doing with the sentence, and what happened a moment ago. */
export interface SentenceView {
  opened: Opened | null;
  /** Shipped just now, the latest first; `fresh` while it is still green. */
  news: DenWork[];
  fresh: boolean;
  /** The scout has just found something. */
  found: { count: number; projectName: string } | null;
  /** Questions that wait and are not on the page themselves. */
  aside: number;
  /** Your own words for a piece of work, when they are known (`ownWords`). */
  askedFor(work: DenWork): string | null;
  clock(at: number): string;
}

export const PLAIN_VIEW: SentenceView = {
  opened: null,
  news: [],
  fresh: false,
  found: null,
  aside: 0,
  askedFor: () => null,
  clock: () => "",
};

export const ids = (works: DenWork[]) => works.map((work) => work.id);
