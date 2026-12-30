import {
  type ItemRecord,
  NOTICE_BATCH_CODE,
  NoticeBatchData,
  type Role,
  RoleMessageResponse,
  RoleSessionResponse,
  Snapshot,
  ThreadItemsPage,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

describe("orchestration (§8): role sessions, digest, tools, notices, conflicts", () => {
  let h: Harness;
  let pmId: string;

  const call = (
    role: Role,
    name: string,
    args: unknown,
    sessionId: string,
    projectId: string | null,
  ) =>
    h.server.services.tools.call(name, args, {
      role,
      sessionId,
      projectId,
      caller: "mcp",
      signal: new AbortController().signal,
    });

  const items = async (sessionId: string): Promise<ItemRecord[]> => {
    const d = await h.detail(sessionId);
    if (!d.session.rootThreadId) return [];
    const res = await h.api(
      "GET",
      `/sessions/${sessionId}/threads/${d.session.rootThreadId}/items?limit=500`,
    );
    return ThreadItemsPage.parse(res.body).items;
  };
  const statusIs = (id: string, status: string) =>
    waitUntil(async () => {
      const d = await h.detail(id);
      return d.session.status === status ? d : undefined;
    });

  beforeAll(async () => {
    h = await startHarness({
      orchestration: { wake: { debounceMs: 50, maxWaitMs: 300 }, askTimeoutMs: 15_000 },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("filters tools by role", async () => {
    const names = (role: Role) => h.server.services.tools.list(role).map((t) => t.name);
    expect(names("orchestrator")).toEqual(
      expect.arrayContaining([
        "get_overview",
        "list_projects",
        "create_project",
        "update_project",
        "message_pm",
        "ask_pm",
        "list_inbox",
      ]),
    );
    expect(names("orchestrator")).not.toContain("start_session");
    expect(names("pm")).toEqual(
      expect.arrayContaining(["start_session", "get_project_status", "ask_user"]),
    );
    expect(names("pm")).not.toContain("ask_pm");
    expect(names("agent")).not.toContain("start_session");
    expect(names("agent")).not.toContain("get_overview");
    const denied = await call(
      "agent",
      "start_session",
      { prompt: "x", purpose: "x" },
      "a",
      h.projectId,
    );
    expect(denied).toMatchObject({ isError: true, text: "Unknown tool: start_session" });
    const awareness = h.server.services.tools
      .list("pm")
      .filter((t) =>
        [
          "get_project_status",
          "list_sessions",
          "list_scheduled_runs",
          "skip_next_run",
          "stop_session",
        ].includes(t.name),
      );
    expect(awareness.every((t) => t._meta?.["anthropic/alwaysLoad"] === true)).toBe(true);
  });

  it("creates the PM lazily in the read-only project root and prepends the digest", async () => {
    const before = RoleSessionResponse.parse(
      (await h.api("GET", `/orchestration/projects/${h.projectId}/pm`)).body,
    );
    expect(before.session).toBeNull();
    const sent = RoleMessageResponse.parse(
      (
        await h.api("POST", `/orchestration/projects/${h.projectId}/pm/messages`, {
          input: { text: "hello pm" },
        })
      ).body,
    );
    pmId = sent.sessionId;
    // A lazily created PM is idle once it has started, before its queued first message
    // is flushed, so wait for the message's turn to finish rather than for the first idle.
    await waitUntil(async () => {
      const d = await h.detail(pmId);
      if (d.session.status !== "idle" || !d.session.rootThreadId) return undefined;
      const hasMessage = (await items(pmId)).some((r) => r.item.kind === "user_message");
      return hasMessage && (await h.detail(pmId)).session.status === "idle" ? true : undefined;
    });
    const pm = (await h.detail(pmId)).session;
    expect(pm).toMatchObject({
      role: "pm",
      projectId: h.projectId,
      worktreePath: null,
      cwd: h.repo,
    });
    const user = (await items(pmId)).find((r) => r.item.kind === "user_message");
    const text = user?.item.kind === "user_message" ? user.item.input.text : "";
    expect(text).toContain("<codeden_status project=");
    expect(text).toContain("Running: none");
    expect(text.endsWith("hello pm")).toBe(true);
    const snapshot = Snapshot.parse((await h.api("GET", "/snapshot")).body);
    expect(snapshot.roleSessions?.pms[h.projectId]).toBe(pmId);
    // Same session afterwards.
    const again = RoleSessionResponse.parse(
      (await h.api("POST", `/orchestration/projects/${h.projectId}/pm`)).body,
    );
    expect(again.session?.id).toBe(pmId);
  });

  it("wakes the PM with typed notices when its agent finishes", async () => {
    const started = JSON.parse(
      (
        await call(
          "pm",
          "start_session",
          { prompt: "Fix the typo", purpose: "Fix typo", workKey: "issue:3" },
          pmId,
          h.projectId,
        )
      ).text,
    );
    expect(started.status).toBe("started");
    const batch = await waitUntil(async () => {
      for (const r of await items(pmId)) {
        if (r.item.kind !== "notice" || r.item.code !== NOTICE_BATCH_CODE) continue;
        const data = NoticeBatchData.parse(r.item.data);
        if (
          data.notices.some(
            (n) => n.type === "session.finished" && n.sessionId === started.sessionId,
          )
        )
          return data;
      }
      return undefined;
    });
    expect(batch.notices.length).toBeGreaterThanOrEqual(1);
    await statusIs(pmId, "idle");
    const undelivered = h.server.services.orchestration.notices.undelivered("pm", h.projectId);
    expect(undelivered.find((n) => n.sessionId === started.sessionId)).toBeUndefined();
  });
});
