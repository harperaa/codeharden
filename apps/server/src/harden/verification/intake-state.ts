import type {
  FactoryItemStage,
  MergeCheckName,
  MergeCheckState,
  VerificationCause,
  VerificationCommandClass,
  VerificationProcessEvent,
  VerificationProjectSettings,
} from "@codeden/contracts";
import type { IntakeTx } from "./record-db";

/**
 * The factory intake's memory between upstream events (`docs/codeharden-verification-design.md`
 * §3.3, "The factory's work", "Process causes"): what it needs from earlier events to read a later
 * one (a pull request's head, an item's last checks, when a session stopped). It is saved in the
 * record's `meta` with the cursor, in the same transaction as the rows it led to, so a restart
 * goes on from exactly where the last batch committed.
 */

/** A factory item, as the intake last read it. */
export interface ItemMemo {
  projectId: string;
  pr: number | null;
  stage: FactoryItemStage;
  builder: string | null;
  /** The run of its pull request's current head; null before a head is known. */
  runId: string | null;
  runHead: string | null;
  runStartedAt: string | null;
  runEnded: boolean;
  /**
   * Each check as last read: state, time, and the run it was read in (a result read before a new
   * head carries over unchanged until the factory decides it again, so it is not the new head's).
   */
  checks: Partial<
    Record<MergeCheckName, { state: MergeCheckState; at: string; runId?: string | null }>
  >;
  attempts: number;
  /** A revise round started and not yet seen through to a decided result. */
  round: {
    id: string;
    runId: string;
    round: number;
    startedAt: string;
    failures: Array<{ check: MergeCheckName; cause: VerificationCause | null }>;
  } | null;
  /** Escapes recorded for it (`revert`, `spot:<sampledAt>`), so none twice. */
  escaped: string[];
  /** Its one rebuild (`rebuiltFrom`) was recorded as a conflict. */
  rebuilt?: boolean;
}

/** A session, as the intake last read it. */
export interface SessionMemo {
  projectId: string;
  pr: number | null;
  itemId: string | null;
  status: string | null;
  stoppedAt: string | null;
  /** A factory stop's reason (`FactoryStop`), for `stopped_resumed`. */
  stopReason: string | null;
  /** When a runner restart cut its turn off; cleared at its next turn. */
  interruptedAt: string | null;
}

export interface IntakeState {
  v: 1;
  /** Upstream events of a known type it couldn't parse (a newer shape), skipped and counted. */
  skipped: number;
  /** `projectId#number` → the pull request's head, from `pr.opened` and `pr.updated`. */
  heads: Record<string, string>;
  /** `projectId#number` → when it turned `conflicting`. */
  conflicts: Record<string, string>;
  /** `projectId#number` → closed unmerged. */
  closed: Record<string, true>;
  /** `projectId#number` → the factory item whose pull request it is. */
  prItem: Record<string, string>;
  items: Record<string, ItemMemo>;
  sessions: Record<string, SessionMemo>;
  /** `sessionId:itemId` → when an approval request started. */
  approvals: Record<string, string>;
  /** A factory item's new builder session → when the old one was replaced. */
  swaps: Record<string, { itemId: string; at: string }>;
}

export const emptyIntakeState = (): IntakeState => ({
  v: 1,
  skipped: 0,
  heads: {},
  conflicts: {},
  closed: {},
  prItem: {},
  items: {},
  sessions: {},
  approvals: {},
  swaps: {},
});

/** The saved state, or a fresh one when there is none or it can't be read. */
export function parseIntakeState(text: string | null): IntakeState {
  if (!text) return emptyIntakeState();
  try {
    const parsed = JSON.parse(text) as Partial<IntakeState>;
    if (parsed.v !== 1) return emptyIntakeState();
    return { ...emptyIntakeState(), ...parsed } as IntakeState;
  } catch {
    return emptyIntakeState();
  }
}

export const prKey = (projectId: string, number: number) => `${projectId}#${number}`;

/** One upstream event as the intake reads it. */
export interface IntakeEvent {
  seq: number;
  ts: string;
  type: string;
  sessionId: string | null;
  payload: unknown;
}

/** What one event's handler works with. */
export interface IntakeCtx {
  tx: IntakeTx;
  state: IntakeState;
  event: IntakeEvent;
  /** The project's CI cause words (`ciCauseNames`), for a factory CI failure's cause. */
  ciCauseNames(projectId: string): VerificationProjectSettings["ciCauseNames"];
}

/** Append one process record (`process.recorded`); its id is unique per event, cause and session. */
export function recordProcess(
  c: IntakeCtx,
  p: Omit<VerificationProcessEvent, "id" | "endedAt" | "sourceSeq"> & { endedAt?: string },
): void {
  const { event, tx } = c;
  const endedAt = p.endedAt ?? event.ts;
  tx.attempt(() =>
    tx.append({
      projectId: p.projectId,
      at: endedAt,
      kind: "process.recorded",
      payload: {
        ...p,
        id: `fp-${event.seq}-${p.cause}${p.sessionId ? `-${p.sessionId}` : ""}`,
        endedAt,
        sourceSeq: event.seq,
      },
    }),
  );
}

/** Factory items with a pull request but no known head, per project (no run yet). */
export function withoutHead(state: IntakeState, projectId?: string): number {
  return Object.values(state.items).filter(
    (m) => m.pr !== null && m.runHead === null && (!projectId || m.projectId === projectId),
  ).length;
}

/**
 * An approval's command by its form (§3.3, `approval_wait`): from the text only, never through
 * the approval classifier. Compound first: one command that chains others is the form that stops.
 */
export function commandClass(command: string | undefined | null): VerificationCommandClass | null {
  if (!command?.trim()) return null;
  const text = command.trim();
  if (/&&|\|\||;|\||\$\(|`|<<-?\s*['"]?\w/.test(text)) return "compound";
  const first = (text.split(/\s+/)[0] ?? "").replace(/^.*\//, "");
  if (["curl", "wget", "ssh", "scp", "rsync", "nc", "ping", "ftp", "sftp", "gh"].includes(first)) {
    return "network";
  }
  if (first === "git") return "git";
  if (
    [
      "npm",
      "npx",
      "pnpm",
      "yarn",
      "bun",
      "bunx",
      "pip",
      "pip3",
      "uv",
      "cargo",
      "go",
      "brew",
    ].includes(first) ||
    first === "corepack"
  ) {
    return "package_manager";
  }
  return "other";
}
