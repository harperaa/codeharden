/** Numbers the way a person says them, so the sentence never breaks into figures. */

const ONES =
  "no one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const IRREGULAR: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

/** "no", "fourteen", "twenty-two", "a hundred and four"; figures from a thousand on. */
export function cardinal(n: number): string {
  if (n < 20) return ONES[n] ?? String(n);
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ""}`;
  if (n < 1000) {
    const hundreds = n < 200 ? "a hundred" : `${ONES[Math.floor(n / 100)]} hundred`;
    return n % 100 ? `${hundreds} and ${cardinal(n % 100)}` : hundreds;
  }
  return n.toLocaleString("en");
}

/** "fourteenth", "twenty-first", "hundred and fourth": said after "the". */
export function ordinal(n: number): string {
  if (n >= 1000) return `${n.toLocaleString("en")}th`;
  const said = cardinal(n).replace(/^a hundred/, "hundred");
  const cut = Math.max(said.lastIndexOf(" "), said.lastIndexOf("-")) + 1;
  const last = said.slice(cut);
  const ending = IRREGULAR[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return said.slice(0, cut) + ending;
}

/** The form of a word that goes with a count. */
export const plural = (n: number, one: string, more = `${one}s`): string => (n === 1 ? one : more);
