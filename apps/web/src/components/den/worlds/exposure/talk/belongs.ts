import type { DenMessage, DenNeed, DenState } from "../../../model/engine";
import { asksToResume, asksToStop, stopChoice } from "../../../model/phrases";

/** What is said to the Den itself it answers this soon. */
const AT_ONCE_MS = 1500;

/** Words of whom one talks to. What the Den says itself has no Markdown, and is there at once. */
export const isReply = ({ from, markdown, streaming, guide }: DenMessage): boolean =>
  from === "den" && (markdown !== undefined || streaming || guide === true);

/** Whether the Den answers this itself: stopping the factory and starting it never go further. */
const isForTheDen = ({ text }: DenMessage): boolean =>
  asksToStop(text) || asksToResume(text) || stopChoice(text, true) !== null;

/** Whether it was the answer to somebody else's question, such as an agent's: that goes to them. */
function isForSomebody(said: DenMessage, { messages }: DenState): boolean {
  const asked = messages.slice(0, messages.indexOf(said)).findLast(({ need }) => need !== null);
  return asked?.answered === said.text && !isOwn(asked.need);
}

/** Whether a question is of whom one talks to, or the Den's own. */
export const isOwn = (need: DenNeed | null): boolean =>
  need !== null && (need.kind === "stop" || (need.workId === null && !need.asker));

/** Whether a reply to it is on its way, or stands further down. */
function isAwaited(said: DenMessage, { messages, speaking }: DenState): boolean {
  const after = messages.slice(messages.indexOf(said) + 1);
  const next = after.findIndex(({ from }) => from === "you");
  return after.slice(0, next < 0 ? undefined : next).some(isReply) || (speaking && next < 0);
}

/**
 * Whether a message answers what the person said, and so stands under it. News of a factory, or
 * the question of an agent, that happens to come next would pass for the answer there. `isOld`: it
 * was there already when the page was built, and only what else was said tells what it is.
 */
export function belongsTo(
  said: DenMessage,
  message: DenMessage,
  { state, isOld }: { state: DenState; isOld: boolean },
): boolean {
  if (message.need) return isOwn(message.need);
  if (isReply(message)) return !isForSomebody(said, state);
  if (message.at - said.at < AT_ONCE_MS || isForTheDen(said)) return true;
  return isOld && !isAwaited(said, state);
}
