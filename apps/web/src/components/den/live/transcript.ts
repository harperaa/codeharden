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

/** Something said in the orchestrator's chat, by the transcript item it comes from. */
export interface Spoken {
  id: string;
  from: "you" | "den";
  text: string;
  links?: DenMessage["links"];
  /** What the orchestrator wrote, before it became `text` and `links`. */
  markdown?: string;
  streaming: boolean;
  /** When its turn started (what the person said) or ended (what was answered). */
  at: number;
}

/**
 * The conversation of the root thread: what the person wrote, what the orchestrator answered, and
 * why it didn't when its turn failed. Tool calls, reasoning, CodeDen's own wake-ups and the digests
 * it adds are not part of it.
 */
export function spokenIn(transcript: TranscriptState): Spoken[] {
  const root = transcript.rootThreadId;
  if (!root) return [];
  const byTurn = new Map<string, Spoken[]>();
  for (const entry of threadItems(transcript, root)) {
    const said = byTurn.get(entry.turnId) ?? [];
    byTurn.set(entry.turnId, said);
    said.push(...spokenItem(transcript, entry));
  }
  let isFailing = false;
  return [...byTurn].flatMap(([turnId, said]) => {
    const turn = transcript.turns[turnId];
    if (turn?.status !== "failed" || turn.kind === "compact") {
      if (turn?.status === "completed") isFailing = false;
      return said;
    }
    // Told for everything the person said, and once for the wake-ups that fail after each other.
    const isNews = !isFailing || said.some((s) => s.from === "you");
    isFailing = true;
    return isNews ? [...said, failure(turn)] : said;
  });
}

const failure = (turn: TurnState): Spoken => ({
  id: `failed:${turn.id}`,
  from: "den",
  ...failedLine(turn.error),
  streaming: false,
  at: Date.parse(turn.completedAt ?? turn.startedAt),
});

function spokenItem(transcript: TranscriptState, { item, turnId }: ItemEntry): Spoken[] {
  const turn = transcript.turns[turnId];
  const started = turn ? Date.parse(turn.startedAt) : 0;
  if (item.kind === "user_message") {
    const { from, text: written } = splitSender(item.input.text, item.input.from);
    if (from !== "user") return [];
    const { text, wake } = foldDigest(written);
    if (wake) return [];
    const files = item.input.attachments.length;
    const said = text || (files > 0 ? `(${plural(files, "attachment")})` : "");
    return said ? [{ id: item.id, from: "you", text: said, streaming: false, at: started }] : [];
  }
  if (item.kind !== "assistant_message") return [];
  const streaming = item.status === "in_progress";
  const reply = readReply(item.text, streaming);
  if (!reply.text && !streaming) return [];
  const at = turn?.completedAt ? Date.parse(turn.completedAt) : started;
  return [{ id: item.id, from: "den", ...reply, markdown: item.text, streaming, at }];
}

/** Whether the orchestrator is in a turn: thinking, working or writing. */
export function isSpeaking(transcript: TranscriptState): boolean {
  return (
    transcript.rootThreadId !== null && activeTurn(transcript, transcript.rootThreadId) !== null
  );
}
