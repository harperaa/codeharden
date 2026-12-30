import { sameWords } from "../model/phrases";
import type { GuideOption, GuideQuestion } from "./questions";

/** The few things typed to the guide that mean one of its answers. Only whole sentences count. */

const YES = ["yes", "yes please", "yep", "sure", "ok", "okay", "go ahead", "do it", "let's go"];
const NO = ["no", "no thanks", "not now", "later", "skip"];
const LEAVE = [
  "leave the tutorial",
  "stop the tutorial",
  "quit the tutorial",
  "end the tutorial",
  "exit the tutorial",
  "skip the tutorial",
  "leave tutorial",
];
const START_OVER = [
  "start over",
  "start the tutorial over",
  "start over with the tutorial",
  "start the tutorial again",
  "restart the tutorial",
];

const says = (words: readonly string[], text: string) => words.some((w) => sameWords(w, text));

export const asksToLeave = (text: string) => says(LEAVE, text);
export const asksToStartOver = (text: string) => says(START_OVER, text);

/** The option a typed sentence picks: its own words, or a plain yes or no where one is meant. */
export function optionMeant({ options }: GuideQuestion, text: string): GuideOption | undefined {
  const exact = options.find((o) => sameWords(o.label, text));
  if (exact) return exact;
  if (says(YES, text)) return options.find((o) => o.primary);
  if (says(NO, text)) return options.find((o) => ["decline", "skip", "leave"].includes(o.id));
  return undefined;
}
