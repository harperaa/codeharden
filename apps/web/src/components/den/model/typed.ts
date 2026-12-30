import type { DenMessage, DenNeed } from "./engine";

/**
 * What typed words mean, by one rule for every engine. Whom they are for is said by whoever sends
 * them (`Addressee`) and never guessed. "Stop" comes first, whoever it is said to. Then, for a
 * question, its options' own words; then starting again. What is left is here. A question back
 * settles nothing and goes to whoever one talks to; unless it is they who ask, and wait for exactly
 * this answer, or it says what should change ("Can you also add a test?"). Anything else is the
 * answer the person sees they are giving.
 */
export function isAnswer(need: DenNeed, text: string): boolean {
  if (!need.freeText) return false;
  const isTheirs = need.asker === null || need.kind === "approve_spec";
  return isTheirs || !/\?["')\s]*$/.test(text);
}

/**
 * The open question to put again: the person said something else after it, and got a reply, so it
 * is no longer the last thing on screen.
 */
export function questionToRepeat(messages: readonly DenMessage[]): DenMessage | undefined {
  const at = messages.findLastIndex(
    (m) => m.need !== null && m.need.kind !== "stop" && m.answered === null,
  );
  if (at < 0) return undefined;
  const after = messages.slice(at + 1);
  const said = after.findIndex((m) => m.from === "you");
  return said >= 0 && after.slice(said + 1).some((m) => m.from === "den")
    ? messages[at]
    : undefined;
}

/** Why words for a question that isn't open any more are given back. */
export const SETTLED = "That question was settled in the meantime, so your answer went nowhere.";

/** How the earlier message of a repeated question is closed. */
export const ASKED_AGAIN = "Asked again";
