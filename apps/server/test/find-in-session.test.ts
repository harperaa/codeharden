import { type Item, TranscriptSearchQuery } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { indexItem } from "../src/services/search/index-writer";
import { CANDIDATE_BUDGET, searchTranscripts } from "../src/services/search/search";

let database: Database;

beforeEach(() => {
  database = openDatabase(":memory:");
});
afterEach(() => database.close());

function addSession(id: string, archived = false): void {
  database.client
    .prepare(
      "INSERT INTO sessions (id, project_id, role, started_by, purpose, work_key, scope, provider, autonomy, status, cwd, created_at, updated_at, archived_at) VALUES (?, 'p1', 'agent', '{\"kind\":\"user\"}', 'test', ?, '{}', 'fake', 'auto', 'idle', '/tmp', 'x', 'x', ?)",
    )
    .run(id, `k-${id}`, archived ? "x" : null);
  addThread(id, "root");
}

function addThread(sessionId: string, id: string, parentItemId: string | null = null): void {
  database.client
    .prepare(
      "INSERT INTO threads (session_id, id, parent_thread_id, parent_item_id, created_at) VALUES (?, ?, ?, ?, 'x')",
    )
    .run(sessionId, id, parentItemId ? "root" : null, parentItemId);
}

let position = 0;
/** Store a reply and index it, as the projection does. */
function say(sessionId: string, id: string, text: string, threadId = "root"): void {
  const item = { id, kind: "assistant_message", status: "completed", text } as Item;
  database.client
    .prepare(
      "INSERT INTO items (session_id, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at) VALUES (?, ?, ?, 'u1', ?, 'assistant_message', 'completed', ?, '2026-11-07T10:00:00.000Z', 'x')",
    )
    .run(sessionId, id, threadId, position++, JSON.stringify(item));
  database.db.transaction((tx) => indexItem(tx, sessionId, item));
}

const search = (q: string, more: object = {}) =>
  searchTranscripts(database.db, TranscriptSearchQuery.parse({ q, ...more }));
const ids = (r: ReturnType<typeof search>) => r.hits.map((h) => h.itemId);

describe("searching one session", () => {
  it("returns that session's matches only, newest first, each once over the pages", () => {
    addSession("mine");
    addSession("other");
    for (let i = 0; i < 7; i++) {
      say("mine", `m${i}`, `The webhook retried ${i} times`);
      say("other", `o${i}`, `Another webhook, ${i}`);
    }
    say("mine", "quiet", "Nothing to see");

    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = search("webhook", { sessionId: "mine", limit: 3, cursor });
      expect(page.hits.every((h) => h.sessionId === "mine")).toBe(true);
      pages.push(ids(page));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(pages).toEqual([["m6", "m5", "m4"], ["m3", "m2", "m1"], ["m0"]]);
    // Without a session, as before: everyone's.
    expect(ids(search("webhook", { limit: 100 }))).toHaveLength(14);
    expect(ids(search("webhook", { sessionId: "nobody" }))).toEqual([]);
  });

  it("finds an old session's matches on the first page, behind more newer ones than a request looks at", () => {
    addSession("old");
    addSession("busy");
    say("old", "first", "The webhook retries");
    database.client.exec("BEGIN");
    const insert = database.client.prepare(
      "INSERT INTO item_search (session_id, item_id, text) VALUES ('busy', ?, 'webhook')",
    );
    for (let i = 0; i <= CANDIDATE_BUDGET; i++) insert.run(`b${i}`);
    database.client.exec("COMMIT");
    const found = search("webhook", { sessionId: "old" });
    expect(ids(found)).toEqual(["first"]);
    expect(found.nextCursor).toBeNull();
  });

  it("goes on with a cursor when the session has more items than a request looks at", () => {
    addSession("long");
    say("long", "first", "The webhook retries");
    database.client.exec("BEGIN");
    const insert = database.client.prepare(
      "INSERT INTO item_search (session_id, item_id, text) VALUES ('long', ?, 'something else')",
    );
    for (let i = 0; i < CANDIDATE_BUDGET; i++) insert.run(`x${i}`);
    database.client.exec("COMMIT");
    const page = search("webhook", { sessionId: "long" });
    expect(page.hits).toEqual([]);
    expect(page.nextCursor).not.toBeNull();
    const next = search("webhook", { sessionId: "long", cursor: page.nextCursor });
    expect(ids(next)).toEqual(["first"]);
    expect(next.nextCursor).toBeNull();
  });

  it("names the subagent's thread and the card in the session's own thread", () => {
    addSession("mine");
    say("mine", "card", "Started a helper");
    addThread("mine", "child", "card");
    say("mine", "inside", "The webhook is in retry.ts", "child");
    expect(search("webhook", { sessionId: "mine" }).hits).toMatchObject([
      { itemId: "inside", threadId: "child", anchorItemId: "card" },
    ]);
  });

  it("matches short terms and every term, ignoring case and accents, and marks them", () => {
    addSession("mine");
    say("mine", "a", "Open the PR for the café");
    say("mine", "b", "Open the door");
    expect(ids(search("pr", { sessionId: "mine" }))).toEqual(["a"]);
    // The index has no way to look up two characters across every session.
    expect(ids(search("pr"))).toEqual([]);
    const [hit] = search("CAFE open", { sessionId: "mine" }).hits;
    expect(hit?.snippet.filter((p) => p.match).map((p) => p.text)).toEqual(["Open", "café"]);
    // Nothing left to look for is no match, not every item.
    expect(ids(search("\u0301", { sessionId: "mine" }))).toEqual([]);
  });

  it("still applies the other filters", () => {
    addSession("gone", true);
    say("gone", "a", "The webhook retries");
    const query = { sessionId: "gone", projectId: "p1" };
    expect(ids(search("webhook", query))).toEqual(["a"]);
    expect(ids(search("webhook", { ...query, projectId: "p2" }))).toEqual([]);
    expect(ids(search("webhook", { ...query, includeArchived: false }))).toEqual([]);
  });
});
