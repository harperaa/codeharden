import {
  type AgentAct,
  type AgentEvent,
  type Item,
  type RawEventEnvelope,
  redactSecrets,
} from "@codeden/contracts";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { items, turns } from "../db/schema";

/** What counts as an act of an agent, besides what it is told and what it asks. */
const KINDS = ["tool_call", "reasoning", "assistant_message"];
/** An act that began this recently is news: often it is why somebody began to follow. */
const NEWS_MS = 5_000;
/** More of a text or a command than any label shows. */
const LABEL_CHARS = 400;

/** The act an event tells of, for whoever follows its session; null for any other event. */
export function actIn(event: RawEventEnvelope, followed: ReadonlySet<string>): AgentAct | null {
  const { sessionId } = event;
  if (sessionId === null || !followed.has(sessionId)) return null;
  if (!event.type.startsWith("agent.item.")) return null;
  const payload = event.payload as AgentEvent;
  // A delta names no item: how much of a text there is by now changes no label.
  if (!("item" in payload)) return null;
  const item = outline(payload.item);
  return item && { sessionId, item, past: false };
}

/**
 * What the session's agent is in now: the last thing begun in a turn that still runs, its
 * subagents' included. Null while no turn runs, and before the first act of one.
 */
export function actNow(db: Db, sessionId: string, now: number): AgentAct | null {
  const running = db
    .select({ id: turns.id, threadId: turns.threadId })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")))
    .all();
  // Read thread by thread, from its end: a long session costs no more than a new one.
  const [last] = running
    .flatMap((turn) => lastOf(db, sessionId, turn) ?? [])
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const item = last && outline(last.item);
  return item ? { sessionId, item, past: now - Date.parse(last.createdAt) > NEWS_MS } : null;
}

function lastOf(db: Db, sessionId: string, turn: { id: string; threadId: string }) {
  const last = db
    .select({ turnId: items.turnId, item: items.data, createdAt: items.createdAt })
    .from(items)
    .where(
      and(
        eq(items.sessionId, sessionId),
        eq(items.threadId, turn.threadId),
        inArray(items.kind, KINDS),
      ),
    )
    .orderBy(desc(items.position))
    .limit(1)
    .get();
  return last?.turnId === turn.id ? last : undefined;
}

/** The item without what no label needs, which can be all of a file; null when it is no act. */
function outline(item: Item): Item | null {
  switch (item.kind) {
    case "assistant_message":
      return { ...item, text: startOf(item.text) };
    case "reasoning":
      return {
        ...item,
        text: startOf(item.text),
        ...(item.summary === undefined ? {} : { summary: startOf(item.summary) }),
      };
    case "tool_call": {
      const { input: _input, output: _output, generatedImages: _images, ...call } = item;
      if (call.toolKind === "command")
        return { ...call, command: call.command.slice(0, LABEL_CHARS) };
      if (call.toolKind === "file_edit")
        return { ...call, changes: call.changes.map(({ path, change }) => ({ path, change })) };
      return call;
    }
    default:
      return null;
  }
}

/** Redacted before it is cut: half a secret no longer looks like one. */
const startOf = (text: string) => redactSecrets(text.trimStart()).slice(0, LABEL_CHARS);
