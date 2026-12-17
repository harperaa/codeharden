/**
 * What an entry of `ref-watch.json` must look like to be trusted (the second verification, B4).
 * The record is the server's own, so a wrong shape means it was damaged or tampered with: the
 * whole record then counts as unreadable and every sandbox session is held until a repair.
 */

/** An owed check names its session by a non-empty string. */
export function namesSession(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const sessionId = (raw as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" && sessionId.length > 0;
}

/** A push window has every field of its type. */
export function wellFormedMark(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const m = raw as Record<string, unknown>;
  return (
    typeof m.repo === "string" &&
    typeof m.sessionId === "string" &&
    typeof m.branch === "string" &&
    Array.isArray(m.commits) &&
    m.commits.every((c) => typeof c === "string") &&
    typeof m.openedAt === "number" &&
    (m.closedAt === null || typeof m.closedAt === "number")
  );
}
