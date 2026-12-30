import { splitSender } from "@codeden/contracts";
import { foldDigest } from "@/lib/orchestration";
import {
  activeTurn,
  type ItemEntry,
  type TranscriptState,
  type TurnState,
  threadItems,
} from "@/lib/transcript/reducer";
import type { DenMessage } from "../model/engine";
import { plural } from "../model/words";
import { readReply } from "./plain";
import { failedLine } from "./sayings";

/** Something said in a chat, by the transcript item it comes from. */
export interface Spoken {
  id: string;
  from: "you" | "den";
  text: string;
  links?: DenMessage["links"];
  /** What the agent wrote, before it became `text` and `links`. */
  markdown?: string;
  documents?: DenMessage["documents"];
  streaming: boolean;
  /** When its turn started (what the person said) or ended (what was answered). */
  at: number;
}

/**
 * Who a turn is for. `person`: they said something, or passed something on that is told to them.
 * `news`: CodeDen woke the agent up, which then says what the person has to know, or nothing.
 * `others`: somebody else asked, and gets the answer. Null: nobody has said anything in it yet.
 */
export type TurnFor = "person" | "news" | "others" | null;

/** What an agent that was woken up says when there is nothing to tell (the server's wake-up text). */
const NOTHING = "nothing new.";
/** Also while it is being written. */
const isNothing = (text: string) => NOTHING.startsWith(text.trim().toLowerCase());
/** An answer the person gave to a question that had waited for too long, sent as a message. */
const LATE_ANSWER = "Answer to your earlier question:";

/** What a message really says, and who wrote it. */
function readMessage({ item }: ItemEntry) {
  if (item.kind !== "user_message") return null;
  // CodeDen's digest stands before the line that names the sender.
  const folded = foldDigest(item.input.text);
  const { from, text } = splitSender(folded.text, item.input.from);
  return { from, text, wake: folded.wake };
}

function whoseTurn(entries: readonly ItemEntry[], before: TurnFor): TurnFor {
  for (const entry of entries) {
    const message = readMessage(entry);
    if (!message) continue;
    // Only since the wake-up text asks for it does an agent keep quiet about what is no news.
    if (message.wake) return /nothing new/i.test(message.text) ? "news" : "others";
    // It goes on with what it was doing when CodeDen was started again.
    if (message.from === "codeden") return before ?? "others";
    // A project manager that reports to the orchestrator reports to the person who asked.
    return message.from === "user" || message.from === "pm" ? "person" : "others";
  }
  return null;
}

/** The items of the root thread, turn by turn, and who each is for. */
function turnsOf(transcript: TranscriptState) {
  const root = transcript.rootThreadId;
  if (!root) return [];
  const byTurn = Map.groupBy(threadItems(transcript, root), (entry) => entry.turnId);
  let isFor: TurnFor = null;
  return [...byTurn].map(([turnId, entries]) => {
    isFor = whoseTurn(entries, isFor);
    return { turn: transcript.turns[turnId], entries, isFor };
  });
}

/**
 * The conversation: what the person wrote, what was answered, and why nothing was. Tool calls,
 * reasoning, CodeDen's own wake-ups, the digests it adds and what others are told are not part of
 * it. `partner`: whom they talk to.
 */
export function spokenIn(transcript: TranscriptState, partner: string, chat: string): Spoken[] {
  let isFailing = false;
  return turnsOf(transcript).flatMap(({ turn, entries, isFor }) => {
    const said = isFor === "others" ? [] : entries.flatMap((e) => spokenItem(e, turn, isFor));
    if (!turn || turn.kind === "compact" || isFor === null) return said;
    if (turn.status === "completed") isFailing = false;
    const isYours = said.some((s) => s.from === "you");
    if (turn.status === "failed") {
      // Told for everything the person said, and once for the wake-ups that fail after each other.
      const isNews = !isFailing || isYours;
      isFailing = true;
      const { text, links } = failedLine(turn.error, partner, chat);
      return isNews ? [...said, ending(turn, text, links)] : said;
    }
    if (!isYours || turn.status === "running") return said;
    if (turn.status === "interrupted")
      return [...said, ending(turn, "That was stopped before it was finished.")];
    // Never silence after something they said.
    const isAnswered = said.at(-1)?.from === "den";
    return isAnswered ? said : [...said, ending(turn, "Done, and it had nothing to add.")];
  });
}

const ending = (turn: TurnState, text: string, links?: DenMessage["links"]): Spoken => ({
  id: `${turn.status}:${turn.id}`,
  from: "den",
  text,
  ...(links?.length ? { links } : {}),
  streaming: false,
  at: Date.parse(turn.completedAt ?? turn.startedAt),
});

/** Replies as they are read, by the item they come from: the same item is never read twice. */
const replies = new WeakMap<ItemEntry, ReturnType<typeof readReply>>();

function spokenItem(entry: ItemEntry, turn: TurnState | undefined, isFor: TurnFor): Spoken[] {
  const { item } = entry;
  const started = turn ? Date.parse(turn.startedAt) : 0;
  if (item.kind === "user_message") {
    const message = readMessage(entry);
    if (message?.from !== "user" || message.wake || message.text.startsWith(LATE_ANSWER)) return [];
    const files = item.input.attachments.length;
    const said = message.text || (files > 0 ? `(${plural(files, "attachment")})` : "");
    if (!said) return [];
    return [{ id: item.id, from: "you", text: said, streaming: false, at: started }];
  }
  if (item.kind !== "assistant_message") return [];
  if (isFor === "news" && isNothing(item.text)) return [];
  const streaming = item.status === "in_progress";
  const reply = replies.get(entry) ?? readReply(item.text, streaming);
  replies.set(entry, reply);
  if (!reply.text && !streaming) return [];
  const at = turn?.completedAt ? Date.parse(turn.completedAt) : started;
  return [{ id: item.id, from: "den", ...reply, markdown: item.text, streaming, at }];
}

/** The turn that runs now, and who it is for. */
export function runningTurn(
  transcript: TranscriptState | undefined,
): { turn: TurnState; isFor: TurnFor } | null {
  const root = transcript?.rootThreadId;
  const turn = transcript && root ? activeTurn(transcript, root) : null;
  if (!transcript || !turn) return null;
  const own = turnsOf(transcript).find((t) => t.turn?.id === turn.id);
  return { turn, isFor: own?.isFor ?? null };
}
