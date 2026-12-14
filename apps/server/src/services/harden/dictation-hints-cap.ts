/**
 * Caps the text scanned for dictation hints.
 *
 * Local dictation's hints (`services/voice/hints/dictation-hints.ts`, which arrives with
 * upstream 0.7.20) pick words from a session's recent messages. A message can be any length, so
 * each one is cut to its end before it is scanned: the words said last are the ones a dictated
 * clip most likely refers to, and the rest of a long message adds little to the hint.
 *
 * The call site: `sessionTerms(this.recentMessages(session.id).map(capDictationHintText))`. The
 * drift guard (`scripts/harden/upstream-drift.test.mjs`, `CALL_SITES_ON_ARRIVAL`) checks the hints
 * module calls this once the module exists.
 */

/** How much of each message, from its end, is scanned for dictation hints. */
export const DICTATION_HINT_TEXT_MAX_CHARS = 4_000;

/** The end of one message's text, at most `DICTATION_HINT_TEXT_MAX_CHARS` long. */
export function capDictationHintText(text: string): string {
  return text.length > DICTATION_HINT_TEXT_MAX_CHARS
    ? text.slice(-DICTATION_HINT_TEXT_MAX_CHARS)
    : text;
}
