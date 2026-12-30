import { isHeadless, isService, isShell, isTool, isUserApp, namesElsewhere } from "./programs";
import { type ProcessRow, pathIsInside, programPath, runsInside } from "./rows";

/**
 * What ends with an agent, and with the app of a factory. Decided here and nowhere else
 * (`docs/DESIGN.md` §9, *Stopping an agent*); closing CodeDen goes by it too.
 *
 * A stop ends the agent, always, and with it the MCP servers that CodeDen set up for its session.
 * The agent's turn is interrupted first, so that it ends the command it is running itself: only the
 * agent knows which that is. Of the rest it started, a stop ends only what belongs to its work and
 * nobody else would miss:
 * - in a **worktree** that no other session works in: the commands and servers that run from that
 *   worktree (`isWork`);
 * - anywhere else, such as the **project's own folder**: nothing. The person may be using it, and
 *   CodeDen never guesses.
 *
 * The app of a factory runs in a checkout of its own that nobody else works in, from a command the
 * person approved, so what that command started ends with it (`endsWithCommand`; the server's
 * `services/preview/`).
 *
 * Never, anywhere: programs a person uses, databases and other services that don't run from the
 * worktree, what another session uses, and whatever can't be placed. When in doubt, it is left.
 */
export interface Place {
  /** The session's folder, or the app's. */
  dir: string;
  windows: boolean;
}

/** What has a window, or is known as an app, is a person's, unless it is the project itself. */
export function isPersons(row: ProcessRow, { dir, windows }: Place): boolean {
  const program = programPath(row);
  if (program && pathIsInside(dir, program, windows)) return false;
  return row.hasWindow === true || isUserApp(row, dir, windows);
}

/**
 * Whether something that a command started, which is ended as a whole, ends with it: nearly all of
 * it does. Only to be asked about what is known to come from that command.
 */
export function endsWithCommand(row: ProcessRow, place: Place): boolean {
  if (isPersons(row, place)) return false;
  return !isService(row) || runsInside(place.dir, row, place.windows);
}

/**
 * Whether something an agent left running in its worktree runs from there. Windows doesn't tell
 * where a process works; a tool that the agent started and that names no other place does so in
 * the agent's folder.
 */
export function isWork(row: ProcessRow, place: Place): boolean {
  const { dir, windows } = place;
  if (isPersons(row, place)) return false;
  const isInside = runsInside(dir, row, windows);
  if (isService(row)) return isInside;
  const program = programPath(row);
  if (program && pathIsInside(dir, program, windows)) return true;
  // A browser that a test started has no work but the test's.
  if (isHeadless(row)) return true;
  if (!isTool(row)) return false;
  if (isInside) return true;
  if (row.cwd !== null) return false;
  return isShell(row) || (row.commandLine !== null && !namesElsewhere(row, dir, windows));
}
