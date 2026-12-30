import type { Told } from "../model/draft-target";
import type { DenNeed } from "../model/engine";

/** What is said next to the field, with at most one thing to do about it. */
export interface Notice {
  text: string;
  /** Stays until the draft is sent or gone; anything else goes with the next letter. */
  stays?: boolean;
  action?: { label: string; run: () => void };
  /** Said below it: other words that wait. */
  beside?: Notice;
}

/** Puts a notice into the element a world has for it; null takes it away. */
export function showNotice(element: HTMLElement, notice: Notice | null): void {
  element.toggleAttribute("data-stays", notice?.stays === true);
  if (!notice) {
    element.replaceChildren();
    return;
  }
  const { text, action, beside } = notice;
  if (!action && !beside) {
    if (element.textContent !== text || element.childElementCount) element.textContent = text;
    return;
  }
  const more = beside ? [document.createElement("br"), ...partsOf(beside)] : [];
  element.replaceChildren(...partsOf(notice), ...more);
}

function partsOf({ text, action }: Notice): (string | HTMLElement)[] {
  if (!action) return [text];
  const button = document.createElement("button");
  button.type = "button";
  button.className = "instead";
  button.textContent = action.label;
  button.addEventListener("click", action.run);
  return [`${text} `, button];
}

const LONGEST = 90;
function inShort(words: string): string {
  if (words.length <= LONGEST) return words;
  const cut = words.slice(0, LONGEST);
  return `${cut.slice(0, Math.max(40, cut.lastIndexOf(" ")))}…`;
}

/**
 * Whom the draft is for now. What it says is exactly what the next Enter does. `partner`: whoever
 * one talks to.
 */
export function toldNotice(
  { what, question }: Told,
  partner: string,
  toPartner: () => void,
): Notice {
  const came = "Not sent yet: a question came up while you were writing.";
  if (what === "answer" && question)
    return {
      text: `${came} Send again and this is your answer to “${inShort(question.question)}”`,
      stays: true,
      action: { label: `Send it to ${partner} instead`, run: toPartner },
    };
  if (what === "beside")
    return {
      text: `${came} Send again and this goes to ${partner}, not to the question.`,
      stays: true,
    };
  if (what === "gone")
    return {
      text: `Not sent yet: the question you were answering isn't on screen any more. Send again and this goes to ${partner}.`,
      stays: true,
    };
  return { text: `This goes to ${partner}, not to the question.`, stays: true };
}

/** Words that aren't in the field, because what is there now is for somebody else. */
export interface Kept {
  text: string;
  to: DenNeed | null;
  /** Why they came back, if they did. */
  trouble: string | null;
  /** What had been said about whom they are for. */
  told?: Told | null;
}

export function keptNotice(
  { text, to, trouble }: Kept,
  partner: string,
  putBack: () => void,
): Notice {
  const whose = to ? `your answer to “${inShort(to.question)}”` : `your message to ${partner}`;
  return {
    text: `${trouble ? `${trouble} ` : ""}Kept here, ${whose}: “${inShort(text)}”`,
    stays: true,
    action: { label: "Put it back", run: putBack },
  };
}

export const UNREAD: Notice = {
  text: "There is more to what you would approve. Read it to its end first.",
};
