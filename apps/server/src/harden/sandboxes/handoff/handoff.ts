import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffOptions,
  type HardenHandoffRecord,
  type HardenHandoffResult,
  type HardenHandoffTarget,
  hardenWipMessage,
  MessageSender,
  type Project,
  type Session,
  type StartHardenHandoff,
  StartSessionRequest,
} from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { badRequest, conflict, errorMessage, ServiceError } from "../../../services/errors";
import { sessionWorkdir } from "../../../services/sessions/workdir";
import { hardenWake } from "../hooks";
import type { HardenSandboxService } from "../wrapper";
import { HandoffBook } from "./book";
import { hardenHandoffBrief } from "./brief";
import { HandoffChecks } from "./checks";

const BUSY = new Set<Session["status"]>(["created", "queued", "starting", "running", "waiting"]);
const STARTED = new Set<Session["status"]>([
  "running",
  "waiting",
  "idle",
  "completed",
  "interrupted",
]);
const FAILED = new Set<Session["status"]>(["failed", "stopped"]);
const GIT_MS = 5 * 60_000;

export interface HandoffDeps {
  sandboxes: HardenSandboxService;
  services: AppServices;
  /** The server's git broker's clone URL, when one was given (tests): where `origin` points. */
  cloneUrl?: (project: Project) => Promise<string | null>;
  /** How long a handoff's request waits for the new session's start (the rest goes on after). */
  waitMs?: number;
  /** Between two looks at the new session's status. */
  pollMs?: number;
  log?: (message: string) => void;
}

/**
 * "Continue on …" (phase C10, design §8.3 option B). Everything the target's start checks (the
 * placement, the provider's sign-in for sandboxes, the backend's readiness, its spending cap and
 * `CloudSandboxes.admit`) is asked before anything happens; a refusal changes nothing. Then, in an
 * order where every step can be undone or left as it is: the old session's stopped sandbox is
 * woken through the same gate, its uncommitted work is committed (`wip:`, only when the person
 * said so), its branch is pushed (from a sandbox only through the push rule and
 * `harden.git.push`, never forced), a new session starts on the target from that branch with the
 * brief, and only once it started is the old one made read-only and archived, its sandbox
 * released by the archive rule. A failed push or start leaves the old session usable.
 */
export class HardenHandoffs {
  private readonly book: HandoffBook;
  private readonly inFlight = new Set<string>();
  readonly checks: HandoffChecks;

  constructor(private readonly deps: HandoffDeps) {
    this.book = new HandoffBook(deps.sandboxes.home, deps.log);
    this.checks = new HandoffChecks(deps);
  }

  /** Refused for a session that continues elsewhere: it is read-only (`hardenWake`, a message). */
  assertWritable(sessionId: string): void {
    const record = this.book.continuedAs(sessionId);
    if (record) {
      throw conflict(
        `${HARDEN_HANDOFF_TEXT.readOnly} Continue in its new session (${record.to}).`,
        "handed_off",
      );
    }
  }

  async options(sessionId: string): Promise<HardenHandoffOptions> {
    const { checks } = this;
    const source = this.deps.services.sessionRepo.get(sessionId);
    const project = checks.project(source);
    const continuedAs = this.book.continuedAs(sessionId);
    const from = this.book.continuedFrom(sessionId);
    const blocked = this.blocked(source, project);
    const current = await checks.current(source, project);
    const targets: HardenHandoffTarget[] = [];
    if (project && source.role === "agent") {
      const list = await checks.view.list(project, checks.placementFor(source));
      for (const place of list.placements) {
        if (place.backend === current) continue;
        const reason = blocked ?? (await checks.precheck(source, project, place.backend));
        targets.push({ backend: place.backend, label: place.label, available: !reason, reason });
      }
    }
    return {
      sessionId,
      blocked,
      turnRunning: BUSY.has(source.status),
      inFlight: this.inFlight.has(sessionId),
      branch: source.branch,
      targets,
      continuedAs: continuedAs
        ? await checks.link(continuedAs.to, continuedAs.toBackend, continuedAs.at)
        : null,
      continuedFrom: from ? await checks.link(from.from, from.fromBackend, from.at) : null,
    };
  }

  /** Hand the session over to `req.to`. Throws `ServiceError`s; see the class comment for order. */
  async start(sessionId: string, req: StartHardenHandoff): Promise<HardenHandoffResult> {
    if (this.inFlight.has(sessionId)) {
      throw conflict(HARDEN_HANDOFF_TEXT.inFlight, "handoff_in_flight");
    }
    const { services, sandboxes } = this.deps;
    const { checks } = this;
    const source = services.sessionRepo.get(sessionId);
    const project = checks.project(source);
    const blocked = this.blocked(source, project);
    if (blocked || !project || !source.branch) {
      throw conflict(blocked ?? HARDEN_HANDOFF_TEXT.noBranch, "handoff_refused");
    }
    this.inFlight.add(sessionId);
    let release = true;
    try {
      if (BUSY.has(source.status)) throw conflict(HARDEN_HANDOFF_TEXT.running, "turn_running");
      const fromBackend = await checks.current(source, project);
      if (req.to === fromBackend) throw badRequest("The session already runs there", "same_place");
      const refused = await checks.precheck(source, project, req.to);
      if (refused) throw new ServiceError(409, "handoff_refused", refused);
      const toLabel = await checks.label(req.to);
      const fromLabel = await checks.label(fromBackend);

      // The old session's sandbox, if the lifecycle stopped it, runs again (through the gate).
      await hardenWake(sandboxes, sessionId, "view");
      const runner = services.runners.forSession(sessionId);
      const cwd = sessionWorkdir(source);
      const status = await runner.request({ name: "git.status", cwd }, 30_000).catch((e) => {
        throw new ServiceError(
          502,
          "handoff_failed",
          `The files couldn't be read: ${errorMessage(e)}`,
        );
      });
      if (status.files.length > 0 && req.uncommitted !== "commit") {
        throw conflict(
          `${status.files.length} uncommitted change(s): commit them as a wip: commit, or cancel.`,
          "uncommitted_changes",
        );
      }
      if (BUSY.has(services.sessionRepo.get(sessionId).status)) {
        throw conflict(HARDEN_HANDOFF_TEXT.running, "turn_running");
      }
      let wipCommitted = false;
      if (status.files.length > 0) {
        const message = hardenWipMessage(toLabel);
        await runner.request({ name: "git.commit", cwd, message }, GIT_MS);
        wipCommitted = true;
      }
      const kept = wipCommitted ? " Its wip: commit is kept on the branch." : "";
      const credential = await checks.credential(runner, project);
      try {
        // A sandbox's push becomes `harden.git.push` through the push rule (C6); never forced.
        await runner.request(
          {
            name: "git.push",
            cwd,
            branch: source.branch,
            setUpstream: true,
            ...(credential ? { credential } : {}),
          },
          GIT_MS,
        );
      } catch (error) {
        throw new ServiceError(
          502,
          "handoff_push_failed",
          `The branch couldn't be pushed: ${errorMessage(error)}. The session stays as it was.${kept}`,
        );
      }
      const commit = await runner
        .request({ name: "git.branches", cwd }, 30_000)
        .then((b) => b.branches.find((x) => !x.remote && x.name === source.branch)?.commit ?? null)
        .catch(() => null);
      const brief = await hardenHandoffBrief({
        repo: services.sessionRepo,
        utility: services.utility,
        source,
        providerName: checks.providerInfo(source)?.displayName ?? source.provider,
        from: fromLabel,
        to: toLabel,
        branch: source.branch,
        wipCommitted,
        known: await checks.known(),
      });
      let newId: string;
      try {
        newId = await this.startNew(source, project, req, toLabel, brief);
      } catch (error) {
        throw new ServiceError(
          502,
          "handoff_start_failed",
          `The new session couldn't start: ${errorMessage(error)}. This session stays usable.${kept}`,
        );
      }
      const record: HardenHandoffRecord = {
        from: sessionId,
        to: newId,
        fromBackend,
        toBackend: req.to,
        at: new Date().toISOString(),
        done: false,
      };
      this.book.add(record);
      const outcome = await this.settle(newId, this.deps.waitMs ?? 120_000);
      if (outcome === "failed") {
        this.book.drop(newId);
        throw new ServiceError(
          502,
          "handoff_start_failed",
          `The new session couldn't start on ${toLabel}. This session stays usable.${kept}`,
        );
      }
      if (outcome === "pending") {
        // Still starting (a clone, a setup command): the old one is made read-only once it ran.
        release = false;
        void this.settle(newId, 30 * 60_000)
          .then((late) =>
            late === "started" ? this.finish(source, record) : this.book.drop(newId),
          )
          .catch((e: unknown) => this.deps.log?.(`sandboxes: handoff: ${errorMessage(e)}`))
          .finally(() => this.inFlight.delete(sessionId));
      } else {
        await this.finish(source, record);
      }
      return {
        status: outcome === "started" ? "started" : "starting",
        from: sessionId,
        to: await checks.link(newId, req.to, record.at),
        branch: source.branch,
        commit,
        wipCommitted,
      };
    } finally {
      if (release) this.inFlight.delete(sessionId);
    }
  }

  /**
   * The new session, through upstream's start (which checks the place, the sign-in and the caps
   * once more): the old session's provider, model, permissions and work, a new branch from the
   * pushed one, the brief as its first message. Its work key is the old one's: a deliberate
   * continuation, so the duplicate-work check is answered with `force`.
   */
  private async startNew(
    source: Session,
    project: Project,
    req: StartHardenHandoff,
    toLabel: string,
    brief: string,
  ): Promise<string> {
    const title = `${(source.title ?? source.purpose).slice(0, 170)} (on ${toLabel})`;
    const started = await this.deps.services.sessions.start(
      StartSessionRequest.parse({
        projectId: project.id,
        provider: source.provider,
        ...(source.model ? { model: source.model } : {}),
        ...(source.effort ? { effort: source.effort } : {}),
        autonomy: source.autonomy,
        planMode: source.planMode ?? false,
        purpose: source.purpose,
        ...(source.workKey ? { workKey: source.workKey } : {}),
        ...(source.issue ? { issue: source.issue } : {}),
        title: title.slice(0, 200),
        workspace: { mode: "worktree", baseRef: source.branch ?? undefined, fetch: true },
        // The brief is the app's own message (upstream's sender id for it), not a person's.
        input: { text: brief, attachments: [], from: MessageSender.enum.codeden },
        hardenPlacement: req.to,
        conflict: {
          resolution: "force",
          reason: `It continues session ${source.id} on ${toLabel}`,
        },
      }),
    );
    if (started.status !== "started" && started.status !== "queued") {
      throw new Error(`the start answered ${started.status}`);
    }
    return started.sessionId;
  }

  /** The new session runs: it targets the old one's base branch, and the old one is archived. */
  private async finish(source: Session, record: HardenHandoffRecord): Promise<void> {
    const { services, log } = this.deps;
    this.book.finish(record.to);
    const base = source.baseBranch;
    if (base) {
      services.sessionRepo.update(record.to, (s) =>
        s.baseBranch === base ? s : { ...s, baseBranch: base },
      );
    }
    // Released by the archive rule: a clone with work that exists nowhere else is kept.
    const archived = await services.worktreeCleanup
      .archive(source.id, { force: false })
      .catch((e: unknown) => {
        log?.(`sandboxes: handoff: archiving ${source.id} failed: ${errorMessage(e)}`);
        return null;
      });
    const kept = archived?.worktree.status ?? "unknown";
    log?.(`sandboxes: session ${source.id} continues as ${record.to}; its workspace: ${kept}`);
  }

  /** `started`, `failed`, or `pending` when `ms` passed first. */
  private async settle(sessionId: string, ms: number): Promise<"started" | "failed" | "pending"> {
    const until = Date.now() + ms;
    const poll = this.deps.pollMs ?? 250;
    for (;;) {
      const status = this.deps.services.sessionRepo.find(sessionId)?.session.status;
      if (!status || FAILED.has(status)) return "failed";
      if (STARTED.has(status)) return "started";
      if (Date.now() >= until) return "pending";
      await new Promise((r) => setTimeout(r, poll).unref?.());
    }
  }

  /** Why no handoff can start for the session now, whatever the target; null when one can. */
  private blocked(source: Session, project: Project | null): string | null {
    if (source.role !== "agent") return HARDEN_HANDOFF_TEXT.locked;
    if (this.book.continuedAs(source.id)) return HARDEN_HANDOFF_TEXT.done;
    if (this.inFlight.has(source.id)) return HARDEN_HANDOFF_TEXT.inFlight;
    if (project?.kind !== "github") return HARDEN_HANDOFF_TEXT.notGithub;
    if (!source.branch || source.branch === source.baseBranch) return HARDEN_HANDOFF_TEXT.noBranch;
    return null;
  }
}
