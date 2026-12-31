import type { SQLInputValue } from "node:sqlite";
import type { Db } from "../../db/client";

/**
 * The search rows of one session, newest first, below `before` when given: at most `limit`, read
 * one at a time, so a caller that has its page reads no more text.
 *
 * They come from the session's own rows (the unique index of `item_search` starts with the
 * session), not from the full-text index: that one can't be narrowed to a session, so it would
 * walk the matches of every other session first. The caller checks the text, so terms too short
 * for the full-text index work here as well.
 *
 * `text` is the SQL for the text column, over `item_search s` and `sessions ss`, with `params`.
 */
export function* sessionCandidates<Row>(
  db: Db,
  from: { sessionId: string; before?: number; limit: number },
  text: string,
  params: SQLInputValue[],
): Generator<Row> {
  // Ids alone first: the index holds them, so ordering them reads no text.
  const ids = db.$client
    .prepare(
      `SELECT id FROM item_search WHERE session_id = ? ${from.before === undefined ? "" : "AND id < ?"} ORDER BY id DESC LIMIT ?`,
    )
    .all(
      from.sessionId,
      ...(from.before === undefined ? [] : [from.before]),
      from.limit,
    ) as unknown as { id: number }[];
  const row = db.$client.prepare(`
    SELECT s.id, s.session_id, s.item_id, ${text} AS text
    FROM item_search s
    LEFT JOIN sessions ss ON ss.id = s.session_id
    WHERE s.id = ?
  `);
  for (const { id } of ids) {
    const found = row.get(...params, id) as Row | undefined;
    if (found) yield found;
  }
}
