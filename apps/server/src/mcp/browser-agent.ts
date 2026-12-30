import { UNKNOWN_BROWSER_AGENT } from "@codeden/contracts";
import { and, eq, ne } from "drizzle-orm";
import { items, turns } from "../db/schema";
import type { BrowserAgent } from "../services/browser/browser-service";
import type { ServerToolContext } from "./define";

/**
 * Which of a session's agents sent a browser call. Helpers share their session's token and its
 * browser, but each may only act in what it looked at itself (`looks.ts` in the runner), so the
 * runner needs to tell them apart. Agents say it in the call's metadata, each in its own way:
 * a thread id (Codex), or the id of the tool call, whose item says which thread made it (Claude).
 */

/** The session's own agent, and any that has no helpers to be confused with. */
const MAIN = "main";
/** A call can overtake the event that says whose it is, which follows within moments. */
const ITEM_WAIT_MS = 1_000;
const ITEM_POLL_MS = 20;

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

/** Codex's own metadata, an object or its JSON. */
function codexThread(raw: unknown): string | undefined {
  try {
    const meta = typeof raw === "string" ? JSON.parse(raw) : raw;
    return text((meta as { thread_id?: unknown } | null)?.thread_id);
  } catch {
    return undefined;
  }
}

export async function browserAgent(ctx: ServerToolContext<"session">): Promise<BrowserAgent> {
  if (ctx.browserAgent) return ctx.browserAgent;
  const { services, sessionId, meta = {} } = ctx;
  const own = text(meta.threadId) ?? codexThread(meta["x-codex-turn-metadata"]);
  if (own) return { agent: `thread:${own}`.slice(0, 200) };

  const { db } = services;
  const root = services.sessionRepo.get(sessionId).rootThreadId;
  const call = text(meta["claudecode/toolUseId"]);
  for (let waited = 0; call && waited <= ITEM_WAIT_MS; waited += ITEM_POLL_MS) {
    const item = db
      .select({ threadId: items.threadId })
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.id, call)))
      .get();
    if (item) return { agent: item.threadId === root ? MAIN : `thread:${item.threadId}` };
    await new Promise((resolve) => setTimeout(resolve, ITEM_POLL_MS));
  }
  const helper = db
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.status, "running"),
        ...(root ? [ne(turns.threadId, root)] : []),
      ),
    )
    .limit(1)
    .get();
  return { agent: helper ? UNKNOWN_BROWSER_AGENT : MAIN };
}
