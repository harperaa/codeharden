import type { InboxItem } from "@codeden/contracts";
import { type LiveNeed, requestNeed, workNeed } from "./needs";
import type { Everything } from "./ports";

export interface Asks {
  /** By work item. */
  ofWork: Map<string, LiveNeed>;
  /** Everything that waits, the oldest first. */
  all: LiveNeed[];
}

/**
 * Everything that waits on the person now, for the room whose chat is `chatId`: what that asks is
 * asked by whoever one talks to. A request is matched to its work by its session only.
 */
export function asksOf(sources: Everything, chatId: string | null): Asks {
  const { snapshot, requests, specs, orchestratorId, managers } = sources;
  const names = new Map(snapshot.projects.map((p) => [p.id, p.name]));
  const taken = new Set<string>();
  const oldest = (sessionId: string | null) => {
    const own = requests
      .filter((r) => sessionId !== null && r.inbox.sessionId === sessionId)
      .sort((a, b) => Date.parse(a.inbox.createdAt) - Date.parse(b.inbox.createdAt));
    if (sessionId !== null && own.length > 0) taken.add(sessionId);
    return own[0];
  };

  const ofWork = new Map<string, LiveNeed>();
  for (const item of snapshot.items) {
    const request = oldest(item.activeSessionId);
    const spec = specs.get(item.id);
    const need = workNeed(item, names.get(item.projectId) ?? "", {
      ...(request ? { request } : {}),
      ...(spec ? { spec } : {}),
      specFailed: spec === null,
    });
    if (need) ofWork.set(item.id, need);
  }
  const askerOf = ({ sessionId, projectId }: InboxItem) => {
    if (sessionId === null || taken.has(sessionId)) return null;
    if (sessionId === chatId) return { name: "", itself: true };
    if (sessionId === orchestratorId) return { name: "The orchestrator", itself: false };
    const manager = managers.get(sessionId);
    if (manager) return { name: `The project manager of ${manager.name}`, itself: false };
    // An agent of a factory that isn't on the picture's piece of work right now, such as the one
    // that built it while another one reviews.
    const project = names.get(projectId ?? "");
    return project ? { name: `An agent in ${project}`, itself: false } : null;
  };
  const others = requests.flatMap((request): LiveNeed[] => {
    const asker = askerOf(request.inbox);
    if (!asker) return [];
    const kind = request.inbox.kind === "approval" ? "approval" : "question";
    return [requestNeed(request, asker, kind, null)];
  });
  return {
    ofWork,
    all: [...ofWork.values(), ...others].sort((a, b) => a.since - b.since),
  };
}

/** The open inbox items the Den can ask about: those of the given sessions. */
export function askedOf(inbox: readonly InboxItem[], sessions: ReadonlySet<string>): InboxItem[] {
  return inbox.filter(
    (i) =>
      i.status === "open" &&
      (i.kind === "question" || i.kind === "approval") &&
      i.sessionId !== null &&
      i.requestId !== null &&
      sessions.has(i.sessionId),
  );
}
