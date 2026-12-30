/** The world's own elements, all inside one element so that taking it away takes everything. */
export interface Parts {
  root: HTMLElement;
  field: HTMLTextAreaElement;
  /** The page as plain text, for those who don't see it; the drawn letters are hidden from them. */
  spoken: HTMLElement;
  words: HTMLElement;
  rules: HTMLElement;
  hits: HTMLElement;
  caret: HTMLElement;
  /** What is read at a reading size: a detail, long choices, a long reply. */
  reading: HTMLElement;
  detail: HTMLElement;
  choices: HTMLElement;
  body: HTMLElement;
  /** The full stop: always there, and always the switch. */
  stop: HTMLButtonElement;
  stopLabel: HTMLElement;
  log: HTMLElement;
  /** What is being done, beside the full stop where that waits at the foot. */
  doing: HTMLElement;
  /** Something went wrong, or there is no connection. */
  notice: HTMLElement;
  /** Shown only when a person reaches for them. */
  controls: HTMLElement;
  earlier: HTMLButtonElement;
}

export function buildParts(controls: HTMLElement, doing: HTMLElement): Parts {
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    name: string,
    props: object = {},
  ) => {
    const element = Object.assign(document.createElement(tag), props);
    element.classList.add(`sentence-${name}`);
    return element;
  };
  const hidden = { ariaHidden: "true" };
  const root = make("div", "page");
  const field = make("textarea", "field", {
    rows: 1,
    ariaLabel: "Write a message",
    spellcheck: false,
  });
  field.setAttribute("enterkeyhint", "send");
  field.setAttribute("autocomplete", "off");
  field.setAttribute("autocapitalize", "sentences");
  const spoken = make("p", "spoken");
  spoken.classList.add("sr-only");
  const words = make("div", "words", hidden);
  const rules = make("div", "rules", hidden);
  const hits = make("div", "hits");
  const caret = make("i", "caret", hidden);
  caret.classList.add("is-off");

  const reading = make("div", "reading");
  const detail = make("p", "detail");
  const choices = make("div", "choices");
  const body = make("div", "body");
  reading.append(choices, detail, body);

  const stop = make("button", "stop", { type: "button" });
  const stopLabel = make("span", "stop-label", hidden);
  stop.append(document.createElement("i"), stopLabel);

  const log = make("section", "log", {
    role: "log",
    ariaLive: "polite",
    ariaLabel: "Conversation",
    tabIndex: -1,
  });
  const notice = make("p", "notice", { role: "status" });
  const earlier = make("button", "earlier", { type: "button", textContent: "Earlier" });
  // `data-control`: a finger that lands on it while nobody can see it only shows it.
  earlier.dataset.control = "";
  const foot = make("div", "controls");
  foot.append(earlier, controls);

  root.append(spoken, field, rules, words, caret, hits, reading, stop, log, doing, notice, foot);
  return {
    root,
    field,
    spoken,
    words,
    rules,
    hits,
    caret,
    reading,
    detail,
    choices,
    body,
    stop,
    stopLabel,
    log,
    doing,
    notice,
    controls: foot,
    earlier,
  };
}
