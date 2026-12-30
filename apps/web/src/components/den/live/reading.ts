import { pageHidden } from "@/lib/page-hidden";
import type { DenMessage } from "../model/engine";

/** About fifteen letters a second, and a moment to look up. */
const readingMs = (text: string) => Math.min(90_000, Math.max(10_000, 4_000 + text.length * 65));
/** A reply that asks something back waits this long for its answer. */
const ANSWER_MS = 3 * 60_000;
const asksBack = (text: string) => /\?["')\]*_\s]*$/.test(text);

/**
 * Whether the last words one was told are still being read. A question that waits longer already
 * would take their place, and the person would never know what they were told or asked.
 */
export class Reading {
  private openedAt: number | null = null;
  private last: { id: string; until: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    /** They have had their time. */
    private readonly over: () => void,
  ) {}

  isOn(messages: readonly DenMessage[], now: number): boolean {
    this.openedAt ??= now;
    clearTimeout(this.timer);
    const message = messages.at(-1);
    // Only what an agent wrote has Markdown; the Den's own lines go with their question.
    if (message?.from !== "den" || message.markdown === undefined || message.streaming)
      return false;
    if (pageHidden()) {
      // Nobody reads it now: its time begins when they are back.
      this.last = null;
      this.openedAt = Number.NEGATIVE_INFINITY;
      return true;
    }
    if (this.last?.id !== message.id) {
      const { id, at, text } = message;
      // What was there when the Den opened has been there since it was said.
      const from = at < this.openedAt ? at : now;
      this.last = { id, until: from + (asksBack(text) ? ANSWER_MS : readingMs(text)) };
    }
    const left = this.last.until - now;
    if (left <= 0) return false;
    this.timer = setTimeout(this.over, left + 50);
    return true;
  }

  destroy(): void {
    clearTimeout(this.timer);
  }
}
