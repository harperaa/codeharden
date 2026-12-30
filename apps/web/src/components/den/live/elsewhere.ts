import {
  type DenSnapshot,
  type InboxItem,
  isFactoryMode,
  isFactorySession,
  type Snapshot,
} from "@codeden/contracts";
import { isOpenBlocking } from "@/lib/attention/blocking";

type App = Pick<Snapshot, "inbox" | "sessions" | "projects" | "settings">;

/**
 * Whether the Den asks about this itself. It does for the orchestrator, for the factories (their
 * project managers and the sessions on their work) and for the managers of projects that are being
 * set up here. What a person's own session asks is answered in that session, which the Den shows
 * in its window.
 */
export function isAskedHere(
  item: Pick<InboxItem, "sessionId">,
  app: App,
  den: DenSnapshot | undefined,
): boolean {
  if (den?.items.some((i) => i.activeSessionId !== null && i.activeSessionId === item.sessionId))
    return true;
  const session = app.sessions.find((s) => s.id === item.sessionId);
  if (!session) return false;
  if (session.role === "orchestrator") return true;
  const project = app.projects.find((p) => p.id === session.projectId);
  if (!project) return false;
  if (!isFactoryMode(project.autonomyMode))
    return session.role === "pm" && app.settings.den.settingUp.includes(project.id);
  // A factory's session also while the picture of its work is a moment behind.
  return session.role === "pm" || isFactorySession(session);
}

/** What waits for the person, and counts in the tab's title, without being asked in the Den. */
export const waitsElsewhere = (app: App, den: DenSnapshot | undefined): InboxItem[] =>
  app.inbox.filter((item) => isOpenBlocking(item) && !isAskedHere(item, app, den));
