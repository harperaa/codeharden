import { isApproval, isHarmless } from "../model/answer-guard";
import { DraftTarget } from "../model/draft-target";
import type { Addressee, DenEngine, DenMessage, DenNeed } from "../model/engine";
import { sameWords } from "../model/phrases";
import { onceBack, troubleText } from "../model/trouble";
import { isComposing, isPressAgain, readOn, scrollable } from "./keys";
import { type Kept, keptNotice, type Notice, toldNotice, UNREAD } from "./notice";
import { hasWritten, rememberWritten } from "./written";

export interface MessageFieldOptions {
  engine: DenEngine;
  field: HTMLTextAreaElement;
  /** The question a person can read right now, or none. */
  question: () => DenNeed | null;
  /** Whether the world has put the question which way to stop away, because it was set aside. */
  isStopAway?: () => boolean;
  /** Whether what it would approve hasn't been read to its end. */
  isUnread: () => boolean;
  /** What the space bar scrolls while nothing is written: an approval, or a long reply. */
  reading: () => HTMLElement | null;
  /** It is about to scroll by the person's own hand. `isBack`: towards what was said before. */
  leafs?: (isBack: boolean) => void;
  /** What the field says until the first message ever; null when a world labels it itself. */
  hint: string | null;
  /** Whether typing anywhere in the world goes to the field, and Escape sets a question aside. */
  keys?: boolean;
  /** The draft, or whom it is for, is another one now: draw the field again. */
  changed: () => void;
  /** The words leave the field; the engine is told right after. */
  leaves?: (text: string) => void;
  /** They came back: it didn't get through. */
  returned?: () => void;
  /** What to say next to the field; null when all is well. */
  tell: (notice: Notice | null) => void;
}

/** By room, because a world, or the room, can change while words are on their way. */
interface Desk {
  field: MessageField | null;
  /** What didn't get through, for the field that is there by then. */
  returned: Kept[];
  /** What waits beside the field, because the words in it are for somebody else. */
  kept: Kept[];
  /** What was half written when a question had to take the whole page. */
  away: Kept[];
}
const desks = new WeakMap<object, Desk>();
const roomOf = (engine: DenEngine): object => engine.room ?? engine;
function deskOf(room: object): Desk {
  const desk = desks.get(room) ?? { field: null, returned: [], kept: [], away: [] };
  desks.set(room, desk);
  return desk;
}

/** Whether another world was on screen before, for the same room. */
export const isAnotherWorld = (engine: DenEngine): boolean => desks.has(roomOf(engine));

/** Words that never got to whoever they were for: in the field again, once their room is shown. */
export function giveBack(room: object, text: string, trouble: string): void {
  const desk = deskOf(room);
  desk.returned.push({ text, to: null, trouble });
  desk.field?.takeUp();
}

/**
 * What the message field of every world does: whom a draft is for, sending it, and giving it back
 * when that fails. How the field looks is the world's own.
 */
export class MessageField {
  private target: DraftTarget;
  private room: object;
  private desk: Desk;
  private notice: Notice | null = null;
  /** All that is in the field is about to be replaced. */
  private isReplaced = false;
  private wasOffline: boolean;
  private readonly offs: (() => void)[];

  constructor(private readonly given: MessageFieldOptions) {
    const { engine, field, keys = true } = given;
    this.room = roomOf(engine);
    this.target = new DraftTarget(this.room);
    this.desk = deskOf(this.room);
    this.desk.field = this;
    for (const type of ["beforeinput", "compositionstart"])
      field.addEventListener(type, this.onBefore);
    field.addEventListener("input", this.onInput);
    field.addEventListener("keydown", this.onKey);
    window.addEventListener("keydown", this.holdKeys, true);
    if (keys) window.addEventListener("keydown", this.catchTyping);
    // A question that scrolls away can't be answered by typing any more.
    window.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    this.look();
    this.wasOffline = engine.state.offline;
    this.offs = [engine.subscribe(this.heedBack), engine.on("reset", () => this.follow())];
    // Once the draft of the world before has been put into this one.
    queueMicrotask(() => {
      this.desk.returned.push(...this.desk.away.splice(0));
      this.takeUp();
    });
  }

  destroy(): void {
    window.removeEventListener("keydown", this.holdKeys, true);
    window.removeEventListener("keydown", this.catchTyping);
    window.removeEventListener("scroll", this.onScroll, true);
    for (const off of this.offs) off();
    if (this.desk.field === this) this.desk.field = null;
  }

  /** Another conversation is shown: its own draft is in the field, and the other one waits there. */
  private follow(): void {
    const room = roomOf(this.given.engine);
    if (room === this.room) return;
    const { field, changed } = this.given;
    const text = field.value.trim();
    const { to, told, trouble } = this.target;
    this.desk.field = null;
    if (text) this.desk.away.push({ text, to, told, trouble });
    this.room = room;
    this.target = new DraftTarget(room);
    this.desk = deskOf(room);
    this.desk.field = this;
    field.value = "";
    this.notice = null;
    this.look();
    this.desk.returned.push(...this.desk.away.splice(0));
    this.takeUp();
    changed();
  }

  focus(): void {
    this.given.field.focus({ preventScroll: true });
  }

  get isEmpty(): boolean {
    return !this.given.field.value.trim();
  }

  /** The question on screen that what is in the field, or typed next, is an answer to. */
  get answering(): DenNeed | null {
    const { addressed } = this.target;
    return addressed?.freeText ? addressed : null;
  }

  /** The question on screen may be another one. */
  look(): void {
    const { engine, question, isStopAway } = this.given;
    const isStop = ({ need, answered }: DenMessage) => need?.kind === "stop" && answered === null;
    const stop = engine.state.messages.findLast(isStop)?.need ?? null;
    this.target.look(question(), stop, isStopAway?.() ?? false);
    this.describe();
  }

  /** Whom the draft is for; null is whoever one talks to. */
  get to(): DenNeed | null {
    return this.target.to;
  }

  /** What is half written makes room for a question that needs the page, until `bringBack`. */
  putAway(): void {
    const text = this.given.field.value.trim();
    const { to, told, trouble } = this.target;
    if (text) this.desk.away.push({ text, to, told, trouble });
    this.clear();
  }
  bringBack(): void {
    const { away, returned } = this.desk;
    if (away.length === 0) return;
    returned.push(...away.splice(0));
    this.takeUp();
  }

  /** Gives up the draft. */
  clear(): void {
    this.given.field.value = "";
    this.target.end();
    this.say(null);
    this.describe();
    this.given.changed();
  }

  /** Says something next to the field: what went wrong, usually. */
  say(notice: Notice | null): void {
    this.notice = notice;
    const [kept] = this.desk.kept;
    const { partner } = this.given.engine.state;
    const beside = kept && keptNotice(kept, partner, () => this.putBack());
    this.given.tell(
      notice && beside ? { ...notice, stays: true, beside } : (notice ?? beside ?? null),
    );
  }

  /**
   * What went wrong has been read. Whom a draft is for stays there as long as the draft, if that
   * isn't the question on screen; something else may have been said over it.
   */
  quiet(): void {
    if (this.notice && !this.notice.stays) this.say(null);
    if (!this.notice) this.tellTold();
  }

  async send(): Promise<void> {
    const { engine, field, isUnread } = this.given;
    const text = field.value.trim();
    if (!text) return;
    this.look();
    const stopping = this.target.stopping(text, engine.state.messages);
    if (stopping) {
      this.target.end();
      return this.deliver(text, stopping, null);
    }
    const { addressed } = this.target;
    if (addressed && isUnread() && approves(addressed, text)) {
      this.say(UNREAD);
      return;
    }
    const sending = this.target.send(text);
    if (sending.goes) return this.deliver(text, sending.to, sending.question);
    if (sending.isNews) this.tellTold();
    this.describe();
    this.given.changed();
  }

  private async deliver(text: string, to: Addressee, question: DenNeed | null): Promise<void> {
    const { engine, field, leaves, changed } = this.given;
    const { desk } = this;
    const { partner } = engine.state;
    field.value = "";
    this.say(null);
    this.describe();
    leaves?.(text);
    changed();
    try {
      await engine.send(text, to);
      rememberWritten();
      this.describe();
    } catch (reason) {
      // An answer can fail because its question is settled, and then the reason says so.
      const what = question ? "That wasn't sent." : `That didn't reach ${partner}.`;
      desk.returned.push({ text, to: question, trouble: troubleText(what, reason) });
      desk.field?.takeUp();
    }
  }

  /**
   * Nothing typed is ever lost: what came back stands before whatever was typed since. If that is
   * for somebody else, it waits beside it: words for one must never go out with those for another.
   */
  takeUp(): void {
    const { desk, target } = this;
    if (desk.field !== this) return;
    const { field, returned } = this.given;
    for (const words of desk.returned.splice(0)) {
      const { text, to, trouble, told } = words;
      if (this.isEmpty) this.fill(words);
      else if (to?.id === target.to?.id)
        this.fill({ text: `${text}\n${field.value.trim()}`, to, trouble, told });
      else desk.kept.push(words);
      returned?.();
    }
    this.tellAll();
  }

  private fill({ text, to, trouble, told }: Kept): void {
    const { field, changed } = this.given;
    field.value = text;
    field.setSelectionRange(text.length, text.length);
    this.target.returned(text, to, trouble, told);
    changed();
  }

  /** Puts the words that waited into the field; the ones that are there wait now. */
  private putBack(): void {
    const { desk, target } = this;
    const kept = desk.kept.shift();
    if (!kept) return;
    const text = this.given.field.value.trim();
    if (text) desk.kept.push({ text, to: target.to, trouble: target.trouble });
    this.fill(kept);
    this.focus();
    this.tellAll();
  }

  /** Also of a draft that came along from another world, with what was said about it there. */
  private tellAll(): void {
    const { trouble } = this.target;
    this.say(trouble ? { text: trouble } : null);
    if (!trouble) this.tellTold();
    this.describe();
  }

  private tellTold(): void {
    const { told } = this.target;
    if (!told) return;
    // Without a question on screen nobody would think that it is for one.
    const isPlain = told.what === "aside" && !told.question && !this.given.question();
    const { partner } = this.given.engine.state;
    if (!isPlain) this.say(toldNotice(told, partner, () => void this.sendToThem()));
  }

  /** To whoever one talks to, and not to the question. */
  private async sendToThem(): Promise<void> {
    this.target.setAside();
    this.focus();
    await this.send();
  }

  /** The server is back, so what is said about it being gone isn't true any more. */
  private heedBack = (): void => {
    const { offline } = this.given.engine.state;
    const isBack = this.wasOffline && !offline;
    this.wasOffline = offline;
    if (!isBack) return;
    this.target.back();
    const { kept } = this.desk;
    for (const words of kept) if (words.trouble) words.trouble = onceBack(words.trouble);
    if (this.notice) this.say({ ...this.notice, text: onceBack(this.notice.text) });
    else if (kept.length > 0) this.say(null);
  };

  /** Select all and type, or paste over all: whatever comes now is another draft. */
  private onBefore = (event: Event): void => {
    const { value, selectionStart: from, selectionEnd: to } = this.given.field;
    const type = event instanceof InputEvent ? event.inputType : "insert";
    // The parts of a word being composed, and a corrected word, are still the same draft.
    if (type === "insertCompositionText" || type === "insertReplacementText") return;
    const isAll = value.trim() !== "" && value.slice(from, to).trim() === value.trim();
    this.isReplaced = isAll && type.startsWith("insert");
  };

  private onInput = (event: Event): void => {
    const { field, changed } = this.given;
    const isAnew = this.isReplaced;
    this.isReplaced = false;
    // A draft doesn't begin with a space; on a phone no key says that it was one.
    const isBlank = field.value !== "" && field.value.trim() === "";
    if (isBlank && !(event as InputEvent).isComposing) field.value = "";
    this.look();
    const isUndone = /^history(Undo|Redo)$/.test((event as InputEvent).inputType ?? "");
    this.target.typed(field.value, isUndone ? "undone" : isAnew ? "anew" : "on");
    if (this.isEmpty || isAnew) this.say(null);
    this.quiet();
    this.describe();
    changed();
  };

  private onScroll = ({ target }: Event): void => {
    const world = this.given.field.closest("[data-world]");
    if (target instanceof Node && world?.contains(target)) this.look();
  };

  private onKey = (event: KeyboardEvent): void => {
    if (isComposing(event)) return;
    if (event.key === " " && this.given.field.value === "") {
      this.readOn(event);
      return;
    }
    if (event.key === "Escape" && this.given.keys !== false && this.target.addressed) {
      this.target.setAside();
      this.tellTold();
      this.describe();
      this.given.changed();
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    // A key that is held down presses once.
    if (!event.repeat) void this.send();
  };

  /** The same for every button of this world. */
  private holdKeys = (event: KeyboardEvent): void => {
    if (!isPressAgain(event, this.given.field.closest("[data-world]"))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /** Typing anywhere in this world is typing a message. */
  private catchTyping = (event: KeyboardEvent): void => {
    const { field } = this.given;
    const { activeElement: at } = document;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length !== 1 || at === field) return;
    // Anything outside the world, such as the cog's panel, keeps its own keys.
    const isNowhere = !at || at === document.body;
    if (!isNowhere && !field.closest("[data-world]")?.contains(at)) return;
    if (event.key !== " ") this.focus();
    // What has the keyboard and can be pressed or scrolled does that by itself.
    else if (!at?.closest("button, a, summary") && !scrollable(at as HTMLElement)) {
      this.readOn(event);
    }
  };

  /** The space bar never begins a draft: it goes on reading. */
  private readOn(event: KeyboardEvent): void {
    event.preventDefault();
    this.given.leafs?.(event.shiftKey);
    readOn(this.given.reading(), event);
  }

  private describe(): void {
    const { engine, field, hint } = this.given;
    if (hint === null) return;
    const { addressed, isAside } = this.target;
    const { partner } = engine.state;
    const message = `Message ${partner}`;
    const usual = isAside ? message : hasWritten(engine) ? "" : hint;
    const { answering } = this;
    const shown = answering ? (answering.hint ?? "Or in your own words") : usual;
    const beside = addressed ? `Your answer, or a message to ${partner}` : message;
    const label = answering ? "Your answer" : beside;
    if (field.placeholder !== shown) field.placeholder = shown;
    if (field.getAttribute("aria-label") !== label) field.setAttribute("aria-label", label);
  }
}

/** Whether typed words say yes to an approval, by the words of an option that does. */
function approves(need: DenNeed, text: string): boolean {
  return (
    isApproval(need) &&
    need.options.some((option) => !isHarmless(option) && sameWords(option.label, text))
  );
}
