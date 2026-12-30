/** What a request opens with before it says what is wanted. */
const ASKING =
  /^(?:(?:hey|hi|hello|ok|okay|so|well)[,\s]+)*(?:(?:please|can you|could you|would you|i want|i'd like|i would like|i need|let's|we need|we want|help me)\s+)*(?:(?:to|you to|us to)\s+)?(?:(?:build|make|create|start|write|develop|design|have|get)\s+)?(?:me\s+|us\s+)?/i;
const ARTICLE = /^(?:a|an|the|some|my|our|another|new|little|small|simple|tiny|basic|nice)\s+/i;
/** From here on it is told more about, not named. */
const MORE =
  /[,.;:!?()\n]|\s(?:that|which|where|who|so|with|for|to|because|and|but|like|using|in which|when|while|from|on|in)\s/i;
const LONGEST = 32;
/** Says nothing about which one it is. */
const PLAIN =
  /^(?:app|application|page|web ?page|site|web ?site|web ?app|game|tool|program|thing|something|project|dashboard|bot|script)$/i;
/** What it is about, where the words before that only say what kind of thing it is. */
const ABOUT = [
  /\babout\s+(?:my |our |the |a |an |some )?([\p{L}\p{N}-]+)/iu,
  /\b(?:for|of)\s+(?:my |our |the |a |an |some )?([\p{L}\p{N}-]+)/iu,
  /\b(?:tracks?|shows?|lists?|plans?|counts?|sells?|manages?)\s+(?:my |our |the |a |an |some )?([\p{L}\p{N}-]+)/iu,
];

/**
 * A name for a project, out of the words it was asked for in: "I want to build a little to-do app
 * that syncs" is "To-Do App", and "a website for my bakery" is "Bakery Website". Null when nothing
 * in them would make one.
 */
export function nameFrom(idea: string): string | null {
  let rest = idea.trim().replace(ASKING, "");
  while (ARTICLE.test(rest)) rest = rest.replace(ARTICLE, "");
  const [first = ""] = rest.split(MORE);
  let words = first.trim().split(/\s+/).filter(Boolean).slice(0, 4);
  while (words.join(" ").length > LONGEST) words.pop();
  if (PLAIN.test(words.join(" "))) {
    const subject = ABOUT.map((about) => about.exec(rest)?.[1]).find(Boolean);
    if (!subject) return null;
    words = [subject, ...words];
  }
  const name = words
    .map((word) =>
      word.replace(/(^|-)(\p{Ll})/gu, (_, dash, letter) => dash + letter.toUpperCase()),
    )
    .join(" ");
  return /[\p{L}\p{N}]{2}/u.test(name) ? name : null;
}
