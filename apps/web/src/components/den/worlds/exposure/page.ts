/** The elements the world is made of, and small helpers to make them. */
export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

export interface Page {
  canvas: HTMLCanvasElement;
  /** Names a piece of work beside its star, for a moment. */
  label: HTMLElement;
  /** The time, standing where the day has got to. */
  clock: HTMLElement;
  /** The running clock of the opening. */
  opening: HTMLElement;
  /** One button per piece of work, in order of time, for the keyboard and screen readers. */
  walk: HTMLElement;
  log: HTMLElement;
  /** The way to what came while something else was read. */
  newer: HTMLButtonElement;
  /** Rings around the stars that agents work on. */
  atWork: HTMLElement;
  /** Letters on their way from the field to the conversation. */
  lift: HTMLElement;
  /** What went wrong, or that the connection is gone. */
  notice: HTMLElement;
  form: HTMLFormElement;
  field: HTMLTextAreaElement;
  send: HTMLButtonElement;
  /** The stop control and the cog: only there when somebody reaches for them. */
  controls: HTMLElement;
  stop: HTMLElement;
}

const ARROW =
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M10 16V4.5M5 9.2 10 4.3l5 4.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function buildPage(
  root: HTMLElement,
  cog: HTMLElement | undefined,
  doing: HTMLElement,
): Page {
  const canvas = make("canvas", "plate");
  const label = make("div", "label");
  const clock = make("time", "clock");
  const opening = make("div", "opening-clock", "00:00");
  const atWork = make("div", "at-work");
  for (const picture of [canvas, label, clock, opening, atWork]) {
    picture.setAttribute("aria-hidden", "true");
  }

  const walk = make("div", "walk");
  walk.setAttribute("role", "group");
  walk.setAttribute("aria-label", "Today's work in order of time. Use the arrow keys.");

  const log = make("div", "log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  log.setAttribute("aria-label", "Conversation");
  log.tabIndex = 0;
  const newer = make("button", "newer");
  newer.type = "button";
  newer.hidden = true;

  const lift = make("div", "lift");
  lift.setAttribute("aria-hidden", "true");
  const notice = make("p", "notice");
  notice.setAttribute("role", "status");

  const form = make("form", "say");
  form.autocomplete = "off";
  const field = make("textarea", "field");
  field.rows = 1;
  field.setAttribute("aria-label", "Write a message");
  field.enterKeyHint = "send";
  const send = make("button", "send");
  send.type = "submit";
  send.hidden = true;
  send.setAttribute("aria-label", "Send");
  send.innerHTML = ARROW;
  form.append(field, send);

  const controls = make("div", "controls");
  const stop = make("div", "stop");
  controls.append(stop);
  if (cog) controls.append(cog);

  root.append(canvas, atWork, clock, label, opening, walk, log, newer, lift, doing, notice);
  root.append(form, controls);
  return {
    canvas,
    label,
    clock,
    opening,
    walk,
    log,
    newer,
    atWork,
    lift,
    notice,
    form,
    field,
    send,
    controls,
    stop,
  };
}
