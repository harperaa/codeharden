import { errorMessage } from "../../services/errors";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/**
 * The outside review tools a person may confirm (`docs/codeharden-verification-design.md` §3.3,
 * "Findings"; the page's Confirm tools list, phase 3b): bot accounts that commented on lines and
 * code scanning tools, as seen on the project's recent pull requests the record knows. A name is
 * only offered here; it counts once a person confirms it on this computer (the settings route).
 * Outside reads otherwise happen only once a tool is confirmed, so this reads a few pull requests
 * on demand, and keeps the answer a while.
 */

/** Recent pull requests read for names. */
export const SEEN_PRS = 5;
/** How long an answer is kept before GitHub is asked again. */
export const SEEN_TTL_MS = 10 * 60_000;

const cache = new WeakMap<VerificationPorts, Map<string, { at: number; names: string[] }>>();

/** What was seen last for the project, without asking GitHub; empty before the first read. */
export function seenToolsCached(ports: VerificationPorts, projectId: string): string[] {
  return cache.get(ports)?.get(projectId)?.names ?? [];
}

/** A line comment's author that is a tool: a bot account. */
const isBot = (login: string) => /\[bot\]$/i.test(login) || /-bot$/i.test(login);

/** Names seen on the project's most recent pull requests (bots' comments, scanners' alerts). */
export async function seenTools(
  ports: VerificationPorts,
  db: VerificationRecordDb,
  projectId: string,
): Promise<string[]> {
  const byProject = cache.get(ports) ?? new Map();
  cache.set(ports, byProject);
  const kept = byProject.get(projectId);
  const now = ports.now().getTime();
  if (kept && now - kept.at < SEEN_TTL_MS) return kept.names;
  const recent = [
    ...new Set(
      db
        .runs({ projectId })
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
        .map((r) => r.prNumber),
    ),
  ].slice(0, SEEN_PRS);
  const names = new Set<string>();
  for (const number of recent) {
    try {
      const read = await ports.github.outside(projectId, number);
      for (const c of read.comments) if (isBot(c.author)) names.add(c.author);
      for (const a of read.alerts) names.add(a.tool);
    } catch (error) {
      ports.log(`verification: tools seen on #${number}: ${errorMessage(error)}`);
    }
  }
  // Within the list's limits (`VerificationOutsideTools`): 50 names of at most 100 characters.
  const out = [...names]
    .map((n) => n.trim())
    .filter((n) => n.length > 0 && n.length <= 100)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 50);
  byProject.set(projectId, { at: now, names: out });
  return out;
}
