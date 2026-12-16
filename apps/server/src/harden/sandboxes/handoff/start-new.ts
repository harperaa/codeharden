import {
  MessageSender,
  type Project,
  type ProjectExecutionBackend,
  type Session,
  StartSessionRequest,
} from "@codeden/contracts";
import type { AppServices } from "../../../services/container";

/** The new session's title: the old one's, with where it continues. */
export function newSessionTitle(source: Session, toLabel: string): string {
  return `${(source.title ?? source.purpose).slice(0, 170)} (on ${toLabel})`.slice(0, 200);
}

/**
 * The starts a handoff asked for, by their request object (never a field of the public request):
 * the fork's start step calls the callback with the new session's id the moment the session
 * exists, before it runs (`hardenStartPlacement`), so the handoffs book is correlated by the
 * start's own id (final review of the fixes, minor 11).
 */
const CONTINUATIONS = new WeakMap<object, (sessionId: string) => void>();

/** The callback a handoff gave for this start request, taken once. */
export function takeContinuation(req: object): ((sessionId: string) => void) | undefined {
  const found = CONTINUATIONS.get(req);
  CONTINUATIONS.delete(req);
  return found;
}

/**
 * The new session, through upstream's start (which checks the place, the sign-in and the caps
 * once more): the old session's provider, model, permissions and work, a new branch from the
 * pushed one, the brief as its first message. Its work key is the old one's: a deliberate
 * continuation, so the duplicate-work check is answered with `force`. The brief is the app's own
 * message (upstream's sender id for it): the app's words frame it, and what came from the old
 * session is quoted inside it as input data (`brief.ts`).
 */
export async function startContinuation(
  services: AppServices,
  source: Session,
  project: Project,
  to: ProjectExecutionBackend,
  toLabel: string,
  brief: string,
  /** Called with the new session's id as soon as it exists. */
  created?: (sessionId: string) => void,
): Promise<string> {
  const req = StartSessionRequest.parse({
    projectId: project.id,
    provider: source.provider,
    ...(source.model ? { model: source.model } : {}),
    ...(source.effort ? { effort: source.effort } : {}),
    autonomy: source.autonomy,
    planMode: source.planMode ?? false,
    purpose: source.purpose,
    ...(source.workKey ? { workKey: source.workKey } : {}),
    ...(source.issue ? { issue: source.issue } : {}),
    title: newSessionTitle(source, toLabel),
    workspace: { mode: "worktree", baseRef: source.branch ?? undefined, fetch: true },
    input: { text: brief, attachments: [], from: MessageSender.enum.codeden },
    hardenPlacement: to,
    conflict: {
      resolution: "force",
      reason: `It continues session ${source.id} on ${toLabel}`,
    },
  });
  if (created) CONTINUATIONS.set(req, created);
  let started: Awaited<ReturnType<AppServices["sessions"]["start"]>>;
  try {
    started = await services.sessions.start(req);
  } finally {
    CONTINUATIONS.delete(req);
  }
  if (started.status !== "started" && started.status !== "queued") {
    throw new Error(`the start answered ${started.status}`);
  }
  return started.sessionId;
}
