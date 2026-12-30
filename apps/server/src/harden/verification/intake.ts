import {
  ApprovalRequestItem,
  FACTORY_EVENT_PAYLOADS,
  GITHUB_EVENT_PAYLOADS,
  Session,
  TurnInterruptedEvent,
  type VerificationProjectSettings,
} from "@codeden/contracts";
import { z } from "zod";
import { onFactoryItem } from "./intake-factory";
import { onFactoryLesson } from "./intake-factory-rows";
import { onApproval, onPr, onSession, onTurn } from "./intake-process";
import { type IntakeCtx, type IntakeEvent, parseIntakeState } from "./intake-state";
import type { VerificationRecordDb } from "./record-db";

/**
 * The factory intake (`docs/codeharden-verification-design.md` §3.3, "The factory's work",
 * "Process causes", "Replay without loss or duplicates"): reads upstream's event log in `seq`
 * order from its cursor, the whole log on its first pass, and records the factory's work and the
 * process records with `origin: factory`. A batch's rows, the cursor's move past it and the
 * intake's state commit in one transaction of the record file. It never writes upstream's log or
 * a `FactoryItem`.
 */

/** Upstream events read per transaction. */
export const INTAKE_BATCH = 500;
/** Batches per pass, so a long first pass never holds the server for long. */
export const INTAKE_BATCHES_PER_PASS = 20;

const SessionPayload = z.object({ session: Session });
const PR_TYPES = new Set(["pr.opened", "pr.updated", "pr.closed", "pr.merged"]);

/** Where the intake reads upstream's log from (`EventStore.listAfter`). */
export interface IntakeSource {
  listAfter(
    afterSeq: number,
    limit: number,
  ): Array<{ seq: number; ts: string; type: string; sessionId: string | null; payload: unknown }>;
}

/** One upstream event. A known type it can't parse is skipped and counted; others are ignored. */
export function intakeOne(c: IntakeCtx): void {
  const { event, state } = c;
  const payload = parsePayload(event.payload);
  /** Parse with `schema`, then `use` it; an event that doesn't parse is skipped and counted. */
  const read = <T>(schema: z.ZodType<T>, value: unknown, use: (v: T) => void) => {
    const p = schema.safeParse(value);
    if (p.success) use(p.data);
    else state.skipped += 1;
  };
  const type = event.type;
  if (type === "factory.item.updated") {
    read(FACTORY_EVENT_PAYLOADS[type], payload, (p) => onFactoryItem(c, p.item));
  } else if (type === "factory.lesson.updated") {
    read(FACTORY_EVENT_PAYLOADS[type], payload, (p) => onFactoryLesson(c, p.lesson));
  } else if (PR_TYPES.has(type)) {
    read(GITHUB_EVENT_PAYLOADS[type as "pr.opened"], payload, (p) => onPr(c, type, p.pr));
  } else if (type === "session.created" || type === "session.updated") {
    read(SessionPayload, payload, (p) => onSession(c, p.session));
  } else if (type === "agent.item.started" || type === "agent.item.completed") {
    const item = (payload as { item?: { kind?: unknown } } | null)?.item;
    if (item?.kind !== "approval_request") return;
    read(ApprovalRequestItem, item, (p) => onApproval(c, p, type === "agent.item.completed"));
  } else if (type === "agent.turn.interrupted") {
    read(TurnInterruptedEvent, payload, (p) => onTurn(c, "interrupted", p.reason));
  } else if (type === "agent.turn.started") {
    onTurn(c, "started");
  }
}

function parsePayload(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * One pass: batches of upstream events after the cursor, each in one transaction with the
 * cursor's move and the state. Returns how many events were read.
 */
export function runIntake(
  db: VerificationRecordDb,
  source: IntakeSource,
  ciCauseNames: (projectId: string) => VerificationProjectSettings["ciCauseNames"],
  opts: { batch?: number; batches?: number } = {},
): number {
  const batch = opts.batch ?? INTAKE_BATCH;
  let read = 0;
  for (let i = 0; i < (opts.batches ?? INTAKE_BATCHES_PER_PASS); i++) {
    const { cursor, state: saved } = db.intakeCursor();
    const events = source.listAfter(cursor, batch);
    if (events.length === 0) break;
    db.intakeBatch((tx) => {
      const state = parseIntakeState(saved);
      for (const e of events) {
        const event: IntakeEvent = {
          seq: e.seq,
          ts: e.ts,
          type: e.type,
          sessionId: e.sessionId,
          payload: e.payload,
        };
        intakeOne({ tx, state, event, ciCauseNames });
      }
      return { cursor: (events.at(-1) as { seq: number }).seq, state: JSON.stringify(state) };
    });
    read += events.length;
    if (events.length < batch) break;
  }
  return read;
}

/** The intake's figures for the page: events skipped, factory items without a known head. */
export function intakeFigures(db: VerificationRecordDb): {
  skipped: number;
  state: ReturnType<typeof parseIntakeState>;
} {
  const state = parseIntakeState(db.intakeCursor().state);
  return { skipped: state.skipped, state };
}
