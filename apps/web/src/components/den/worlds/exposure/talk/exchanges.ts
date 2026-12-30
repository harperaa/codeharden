import type { DenEngine, DenMessage, DenNeed } from "../../../model/engine";
import type { Ask } from "./ask";
import { belongsTo, isOwn, isReply } from "./belongs";
import { Speech, type SpeechOptions } from "./speech";
import { Turn } from "./turn";

/** The exchanges kept on the page; older ones come back when somebody scrolls that far. */
const MOST = 60;

export interface ExchangesOptions extends Pick<SpeechOptions, "numberButton" | "openLink"> {
  engine: DenEngine;
  log: HTMLElement;
  /** Makes the answers to a question. */
  askOf(need: DenNeed): Ask;
  /** An exchange grew or shrank by a line or more. */
  resized(turn: Turn): void;
  /** Somebody opened or closed a document in it: what they look at stays where it is. */
  toggled(turn: Turn): void;
}

/** The conversation as exchanges, one under the other, and which message stands in which. */
export class Exchanges {
  all: Turn[] = [];
  private readonly ofMessage = new Map<string, Turn>();
  private readonly speeches = new Map<string, Speech>();
  private readonly yourLines = new Map<string, HTMLElement>();
  /** Older exchanges are put before the others: none is forgotten meanwhile. */
  private isLookingBack = false;

  constructor(private readonly options: ExchangesOptions) {}

  of = (messageId: string): Turn | undefined => this.ofMessage.get(messageId);
  speech = (messageId: string): Speech | undefined => this.speeches.get(messageId);
  yourLine = (messageId: string): HTMLElement | undefined => this.yourLines.get(messageId);
  get last(): Turn | undefined {
    return this.all.at(-1);
  }
  get open(): Turn[] {
    return this.all.filter((turn) => turn.isOpenQuestion);
  }
  /** The first message in an exchange, to find it again by. */
  firstIn(turn: Turn): string | undefined {
    return [...this.ofMessage].find(([, other]) => other === turn)?.[0];
  }

  /** The page anew, from the conversation as it is. */
  rebuild(): void {
    this.destroy();
    this.all = [];
    this.ofMessage.clear();
    this.speeches.clear();
    this.yourLines.clear();
    this.options.log.replaceChildren();
    const { messages } = this.options.engine.state;
    for (const message of messages.slice(-2 * MOST)) this.add(message, true).isSeen = true;
  }

  destroy(): void {
    for (const turn of this.all) turn.destroy();
  }

  /** Puts a message into its exchange: what answers you stands under what you said. */
  add(message: DenMessage, isOld = false): Turn {
    const { state } = this.options.engine;
    const { from, need } = message;
    const asked = this.all.findLast((turn) => !turn.isAside);
    const said = from === "den" && asked?.speech === null ? asked.said : null;
    const joins =
      asked === this.explained(message) ||
      (said !== null && belongsTo(said, message, { state, isOld }));
    const turn = joins && asked ? asked : this.begin(isOld);
    if (!joins) turn.isAside = from === "den" && need === null && !isReply(message);
    this.ofMessage.set(message.id, turn);
    if (message.from === "you") this.yourLines.set(message.id, turn.addYours(message));
    else this.addSpeech(turn, message, isOld);
    turn.settleHeight(true);
    return turn;
  }

  /**
   * The exchange that ends with what whoever asks this has just said: the question stands under it,
   * or it would cover its own explanation.
   */
  private explained({ id, need }: DenMessage): Turn | null {
    if (!need || !isOwn(need) || need.kind === "stop") return null;
    const { messages } = this.options.engine.state;
    const before = messages[messages.findIndex((message) => message.id === id) - 1];
    return before && isReply(before) ? (this.of(before.id) ?? null) : null;
  }

  private addSpeech(turn: Turn, message: DenMessage, isOld: boolean): void {
    const { numberButton, openLink, resized, toggled } = this.options;
    const speech = new Speech({
      numberButton,
      openLink,
      resized: () => resized(turn),
      toggled: () => toggled(turn),
    });
    turn.addSpeech(speech);
    this.speeches.set(message.id, speech);
    speech.update(message, isOld && !message.streaming);
    if (message.streaming) turn.element.setAttribute("aria-busy", "true");
    const open = message.need && message.answered === null ? message.need : null;
    // Which way to stop must not wait for the end of the sentence.
    if (open && (!message.streaming || open.kind === "stop")) this.ask(turn, open).show();
  }

  /** The answers to a question, in its exchange. */
  ask(turn: Turn, need: DenNeed): Ask {
    if (turn.ask) return turn.ask;
    const ask = this.options.askOf(need);
    turn.addAsk(ask);
    return ask;
  }

  private begin(isOld: boolean): Turn {
    const { log } = this.options;
    // Only the first words of an empty conversation stand there.
    if (this.all.length === 0 && !this.isLookingBack) log.replaceChildren();
    const turn = new Turn(isOld);
    this.all.push(turn);
    log.append(turn.element);
    if (this.all.length > MOST && !this.isLookingBack) this.forget(this.all.shift());
    return turn;
  }

  /** The messages before the first exchange that are still known here, or a request for more. */
  earlier(): DenMessage[] {
    const { engine } = this.options;
    const { messages, earlier } = engine.state;
    const [first] = this.all;
    const id = first && this.firstIn(first);
    const before = messages.findIndex((message) => message.id === id);
    if (before > 0) return messages.slice(Math.max(0, before - 2 * MOST), before);
    if (earlier) engine.loadEarlier();
    return [];
  }

  /** Puts older messages before the rest; `reading` stays where it is on screen. */
  putBefore(messages: DenMessage[], reading: Turn | null): void {
    const kept = this.all;
    const [next] = kept;
    if (!next || messages.length === 0) return;
    const { log } = this.options;
    const { element } = reading ?? next;
    const place = element.offsetTop - log.scrollTop;
    this.isLookingBack = true;
    this.all = [];
    for (const message of messages) this.add(message, true).isSeen = true;
    this.isLookingBack = false;
    for (const turn of this.all) next.element.before(turn.element);
    this.all.push(...kept);
    for (const turn of this.all) turn.settleHeight(true);
    log.scrollTop = element.offsetTop - place;
  }

  private forget(turn: Turn | undefined): void {
    if (!turn) return;
    const height = turn.element.offsetHeight;
    turn.destroy();
    this.options.log.scrollTop -= height;
    for (const [id, other] of this.ofMessage) {
      if (other !== turn) continue;
      this.ofMessage.delete(id);
      this.speeches.delete(id);
      this.yourLines.delete(id);
    }
  }
}
