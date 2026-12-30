import { withoutBidi } from "@codeden/contracts";
import { sameDocuments } from "../model/documents";
import type { DenEmitter } from "../model/emitter";
import type { DenLink, DenMessage, DenNeed, DenState } from "../model/engine";
import type { Spoken } from "./transcript";

/**
 * The conversation of a room: the chat with whoever one talks to there, and between it what the Den itself asks and
 * is told (what waits on the person, stopping, starting again), which no model ever sees. Messages
 * keep their object and their id for as long as they are shown.
 */
export class Conversation {
  /** The shown message of each transcript item. */
  private byItem = new Map<string, DenMessage>();
  /** Sent, and not yet back from the server as an item of the transcript. */
  private sent: DenMessage[] = [];
  private ids = 0;

  constructor(
    /** Where the messages are kept, so the state always has a message before its event is told. */
    private readonly state: Pick<DenState, "messages">,
    private readonly emitter: DenEmitter,
    private readonly now: () => number,
  ) {}

  get messages(): DenMessage[] {
    return this.state.messages;
  }

  private set messages(messages: DenMessage[]) {
    this.state.messages = messages;
  }

  /** How many items of the transcript are shown. */
  get known(): number {
    return this.byItem.size;
  }

  /** Starts over with another chat. What was sent before its first turn belongs to the new one. */
  clear(): void {
    this.messages = [...this.sent];
    this.byItem.clear();
  }

  /** Whether something the person sent hasn't shown up in the chat yet. */
  get underway(): boolean {
    return this.sent.length > 0;
  }

  /** Since when that is on its way; null when nothing is. */
  get sentAt(): number | null {
    return this.sent[0]?.at ?? null;
  }

  /** The message a transcript item is shown as. */
  shownFor(itemId: string): DenMessage | undefined {
    return this.byItem.get(itemId);
  }

  /** Takes in the chat as it is now: new messages, more words, earlier turns. */
  follow(spoken: Spoken[]): void {
    const firstKnown = spoken.findIndex((s) => this.byItem.has(s.id));
    const earlier: DenMessage[] = [];
    spoken.forEach((s, i) => {
      const known = this.byItem.get(s.id) ?? this.claimSent(s);
      if (known) this.grow(known, s);
      else if (i < firstKnown) earlier.push(this.make(s));
      else this.arrive(s);
    });
    if (earlier.length === 0) return;
    this.messages = [...earlier, ...this.messages];
    this.emitter.emit("earlier", { messages: earlier });
  }

  /**
   * What the person said that waits for a turn to end, also when it was said before this page was
   * opened, or somewhere else.
   */
  await(queued: readonly { text: string; at: number }[]): void {
    const known = this.sent.map((m) => m.text.trim());
    for (const { text, at } of queued) {
      const i = known.indexOf(text.trim());
      if (i >= 0) known.splice(i, 1);
      else this.sent.push(this.add("you", { text }, null, at));
    }
  }

  private make(s: Spoken): DenMessage {
    const message: DenMessage = { ...s, need: null, answered: null };
    this.byItem.set(s.id, message);
    return message;
  }

  private arrive(s: Spoken): void {
    // Told as it came: first empty, then its words, so every world shows them the same way.
    const { id, from, at } = s;
    const message = this.make(from === "you" ? s : { id, from, at, text: "", streaming: true });
    this.messages = [...this.messages, message];
    this.emitter.emit("message", { message });
    this.grow(message, s);
  }

  private grow(message: DenMessage, spoken: Spoken): void {
    const { text, streaming, links, markdown, documents } = spoken;
    if (message.from === "you") return;
    if (markdown !== undefined) message.markdown = markdown;
    if (links) message.links = links;
    const isMore = !sameDocuments(message.documents, documents);
    if (documents) message.documents = documents;
    if (text !== message.text) {
      const grew = text.startsWith(message.text);
      const delta = grew ? text.slice(message.text.length) : "";
      message.text = text;
      if (grew) this.emitter.emit("delta", { message, delta });
      // Words that were already shown changed: show the message as it is now.
      else this.emitter.emit("reset", {});
    } else if (isMore) this.emitter.emit("delta", { message, delta: "" });
    if (!message.streaming || streaming) return;
    message.streaming = false;
    this.emitter.emit("said", { message });
  }

  /** The message this one was shown as when it was sent, before the server had it. */
  private claimSent(s: Spoken): DenMessage | undefined {
    if (s.from !== "you") return undefined;
    const at = this.sent.findIndex((m) => m.text.trim() === s.text.trim());
    const message = this.sent[at];
    if (!message) return undefined;
    this.sent.splice(at, 1);
    this.byItem.set(s.id, message);
    return message;
  }

  private add(
    from: DenMessage["from"],
    { text, links }: { text: string; links?: readonly DenLink[] },
    need: DenNeed | null = null,
    at = this.now(),
  ): DenMessage {
    const message: DenMessage = {
      id: `here-${++this.ids}`,
      from,
      text,
      ...(links?.length ? { links } : {}),
      streaming: false,
      at,
      need,
      answered: null,
    };
    this.messages = [...this.messages, message];
    this.emitter.emit("message", { message });
    return message;
  }

  /** The Den itself says or asks something. */
  say(text: string, need: DenNeed | null = null): DenMessage {
    return this.add("den", { text: withoutBidi(text) }, need);
  }

  /** The same, with a way on in its words. */
  point(said: { text: string; links: readonly DenLink[] }): DenMessage {
    return this.add("den", said);
  }

  /** The person says something. `sent`: in the chat, so the transcript will have it too. */
  hear(text: string, { sent = false } = {}): DenMessage {
    const message = this.add("you", { text });
    if (sent) this.sent.push(message);
    return message;
  }

  /** What was said didn't get through: it was never said. */
  takeBack(message: DenMessage): void {
    this.sent = this.sent.filter((m) => m !== message);
    this.messages = this.messages.filter((m) => m !== message);
  }

  /** The message with these words that is still on its way. */
  onItsWay(text: string): DenMessage | undefined {
    return this.sent.find((m) => m.text.trim() === text.trim());
  }

  /** The open question about stopping, or about something that waits on the person. */
  asking(about: "stop" | "need"): DenMessage | undefined {
    return this.messages.findLast(
      (m) => m.need && m.answered === null && (m.need.kind === "stop") === (about === "stop"),
    );
  }

  answered(message: DenMessage, label: string): void {
    message.answered = label;
    this.emitter.emit("answered", { message });
  }
}
