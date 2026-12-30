/** Small words both engines and the worlds share: numbers and lists the way a person says them. */

const SMALL = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
];

/** "three", "12" becomes "twelve", 13 stays "13"; `cap` for the start of a sentence. */
export function words(n: number, cap = false): string {
  const word = SMALL[n] ?? String(n);
  return cap ? `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}` : word;
}

/** "a", "a and b", "a, b and c". */
export function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** "one round", "three rounds". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${words(n)} ${n === 1 ? one : many}`;
}
