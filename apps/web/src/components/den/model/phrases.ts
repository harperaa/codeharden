/**
 * The few things a person can type that never reach a model: stopping the factory and starting it
 * again. Only whole sentences count, never a word inside one, so asking about a stop is a question
 * like any other.
 */

/** The words alone: no case, no punctuation, no "please". */
const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\bplease\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const STOP = new Set([
  "stop",
  "stop now",
  "stop right now",
  "stop everything",
  "stop everything now",
  "stop it all",
  "stop the factory",
  "stop the factory now",
  "stop the factories",
  "stop all factories",
]);
const RESUME = new Set([
  "go",
  "go on",
  "carry on",
  "continue",
  "resume",
  "start",
  "start again",
  "start it again",
  "start the factory",
  "start the factory again",
  "okay carry on",
  "ok carry on",
]);
/** Answers that name the choice themselves. */
const NOW = new Set(["stop now", "stop right now", "stop everything now", "stop the factory now"]);
const DRAIN = new Set([
  "finish then stop",
  "finish first",
  "finish first then stop",
  "let them finish",
  "let it finish",
  "let them finish first",
]);
/** Short answers that mean something only when they are said to that question. */
const SHORT: Record<string, "now" | "drain"> = {
  now: "now",
  "right now": "now",
  immediately: "now",
  finish: "drain",
};

export const asksToStop = (text: string) => STOP.has(bare(text));

/** Every factory, also while the Den shows one of them. */
const ALL = new Set([
  "stop everything",
  "stop everything now",
  "stop it all",
  "stop the factories",
  "stop all factories",
]);
export const asksToStopAll = (text: string) => ALL.has(bare(text));

/**
 * The factory a sentence such as "switch to Storefront" asks to see: null for all of them, undefined
 * when it asks nothing like that.
 */
export function asksToSee(
  text: string,
  factories: readonly { id: string; name: string }[],
): string | null | undefined {
  const name = /^(?:(?:switch|change|go) to|show(?: me)?) (.+)$/.exec(bare(text))?.[1];
  if (!name) return undefined;
  if (/^(?:everything|all(?: (?:the |my )?(?:factories|projects))?)$/.test(name)) return null;
  return factories.find((f) => bare(f.name) === name)?.id;
}

/** "New project", or "I want to start a new project", and nothing about what it is yet. */
export const asksForNewProject = (text: string) =>
  /^(?:(?:(?:i want to|i'd like to|i would like to|let's|can we|can you) )?(?:start|create|make|begin|set up|add) )?(?:a |an |another )?(?:brand )?new (?:project|app)$/.test(
    bare(text),
  );

/** Counts only while the factory is stopped or stopping; the caller checks that. */
export const asksToResume = (text: string) => RESUME.has(bare(text));

/**
 * Which way to stop a typed answer picks, for the open stop question. `isForIt`: the words are said
 * to that question. A bare "now" said to anyone else is about something else, so then only an
 * answer that says "stop" or "finish" itself counts.
 */
export function stopChoice(text: string, isForIt: boolean): "now" | "drain" | null {
  const said = bare(text);
  if (NOW.has(said)) return "now";
  if (DRAIN.has(said)) return "drain";
  return isForIt ? (SHORT[said] ?? null) : null;
}

/** The same words, whatever the case and punctuation: for matching a typed answer to an option. */
export const sameWords = (a: string, b: string) => bare(a) !== "" && bare(a) === bare(b);
