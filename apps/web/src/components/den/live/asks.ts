import type { DenSnapshot, InboxItem } from "@codeden/contracts";
import { type LiveNeed, type OpenRequest, type OpenSpec, requestNeed, workNeed } from "./needs";

/** What is known about everything that may wait on the person. */
export interface AskSources {
  snapshot: DenSnapshot;
  requests: readonly OpenRequest[];
  /** Specs that wait for approval, by item id; `null` when one couldn't be read. */
  specs: ReadonlyMap<string, OpenSpec | null>;
  /** The orchestrator's session, and the factory projects' managers with their project's name. */
  orchestratorId: string | null;
  managers: ReadonlyMap<string, string>;
}

export interface Asks {
  /** By work item. */
  ofWork: Map<string, LiveNeed>;
  /** Everything that waits, the oldest first. */
  all: LiveNeed[];
}

/** Everything that waits on the person now. A request is matched to its work by its session only. */
export function asksOf(sources: AskSources): Asks {
  const { snapshot, requests, specs, orchestratorId, managers } = sources;
  const names = new Map(snapshot.projects.map((p) => [p.id, p.name]));
  const oldest = (sessionId: string | null) =>
    requests
      .filter((r) => sessionId !== null && r.inbox.sessionId === sessionId)
      .sort((a, b) => Date.parse(a.inbox.createdAt) - Date.parse(b.inbox.createdAt))[0];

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
  const ofRoles = requests.flatMap((request): LiveNeed[] => {
    const { sessionId, kind } = request.inbox;
    const asker =
      sessionId === null
        ? null
        : sessionId === orchestratorId
          ? { name: "The orchestrator", itself: true }
          : managers.has(sessionId)
            ? { name: `The project manager of ${managers.get(sessionId)}`, itself: false }
            : null;
    if (!asker) return [];
    return [requestNeed(request, asker, kind === "approval" ? "approval" : "question", null)];
  });
  return {
    ofWork,
    all: [...ofWork.values(), ...ofRoles].sort((a, b) => a.since - b.since),
  };
}

/** The open inbox items the Den can ask about: of work in the snapshot, and of the two roles. */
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
