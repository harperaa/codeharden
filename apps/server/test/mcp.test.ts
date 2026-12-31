import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, TOKEN, waitUntil } from "./support/harness";

let h: Harness;
let sessionId: string;
let token: string;

beforeAll(async () => {
  h = await startHarness({ askUserWaitMs: 1_500 });
  sessionId = await h.startFakeSession();
  token = h.server.services.mcpTokens.mint({
    role: "agent",
    sessionId,
    projectId: h.projectId,
  });
});

afterAll(async () => {
  await h?.close();
});

/** An MCP client talking to the runner's local proxy, as agents do (§4.4). */
async function connect(bearer: string): Promise<Client> {
  const url = h.server.runner?.mcpProxyUrl;
  if (!url) throw new Error("no proxy url");
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
    }),
  );
  return client;
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "";

const initialize = (bearer?: string) =>
  fetch(`${h.server.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    }),
  });

describe("CodeDen MCP endpoint", () => {
  it("rejects requests without a valid session token, including the install token", async () => {
    expect((await initialize()).status).toBe(401);
    expect((await initialize(TOKEN)).status).toBe(401);
    expect((await initialize("cdm_not-a-real-token")).status).toBe(401);
    expect((await initialize(token)).status).toBe(200);
  });

  it("lists the tools of the caller's role, core tools marked always-loaded", async () => {
    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "report_progress",
      "ask_user",
      "share_to_chat",
      "suggest_followups",
      "finish",
      "browser_navigate",
      "browser_snapshot",
      "browser_find",
      "browser_click",
      "browser_type",
      "browser_press",
      "browser_hover",
      "browser_mouse",
      "browser_select",
      "browser_upload",
      "browser_dialog",
      "browser_tabs",
      "browser_batch",
      "browser_screenshot",
      "browser_logs",
      "browser_wait",
      "browser_evaluate",
      "browser_open_dev_server",
    ]);
    expect(tools[0]?._meta).toEqual({ "anthropic/alwaysLoad": true });
    // A flat object schema, so every provider accepts it (no top-level anyOf/oneOf).
    const mouse = tools.find((t) => t.name === "browser_mouse")?.inputSchema;
    expect(mouse).toMatchObject({ type: "object", required: ["action", "x", "y"] });
    expect(mouse).not.toHaveProperty("anyOf");
    expect(mouse).not.toHaveProperty("oneOf");
    await client.close();

    const pmToken = h.server.services.mcpTokens.mint({
      role: "pm",
      sessionId: "pm-session",
      projectId: h.projectId,
    });
    const pm = await connect(pmToken);
    const pmTools = (await pm.listTools()).tools;
    expect(pmTools.map((t) => t.name)).toEqual([
      "ask_user",
      "share_to_chat",
      "get_project_status",
      "list_sessions",
      "get_session",
      "start_session",
      "message_session",
      "stop_session",
      "answer_question",
      "list_inbox_items",
      "resolve_inbox_item",
      "list_scheduled_runs",
      "skip_next_run",
      "pause_automation",
      "resume_automation",
      "cancel_queued_run",
      "message_orchestrator",
      "read_project_notes",
      "update_project_notes",
      "list_automations",
      "run_automation",
      "create_automation",
      "update_automation",
      "schedule_wakeup",
      "list_wakeups",
      "cancel_wakeup",
      "factory_guide",
      "factory_setup_status",
      "read_vision",
      "write_vision",
      "commit_project",
      "create_github_repository",
      "set_autonomy_mode",
      "choose_missing_ci",
      "record_owner_grant",
      "end_owner_grant",
      "list_owner_grants",
      "owner_change",
      "list_owner_controls",
      "merge_pull_request",
      "answer_approval",
      "release_for_owner",
    ]);
    await pm.close();
  });

  it("never stores a secrets file as an artifact (attach_evidence could publish it)", async () => {
    const cwd = h.server.services.sessionRepo.get(sessionId).cwd;
    writeFileSync(join(cwd, ".env"), "SECRET=hunter2\n");
    writeFileSync(join(cwd, "notes.txt"), "notes\n");
    const client = await connect(token);
    const before = h.server.services.artifacts.list({ sessionId }).length;
    for (const args of [
      { path: ".env" },
      { path: ".env", name: "config.txt" },
      { path: "notes.txt", name: "id_rsa" },
    ]) {
      const result = await client.callTool({ name: "share_to_chat", arguments: args });
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(text(result)).toMatch(/secrets file/);
    }
    expect(h.server.services.artifacts.list({ sessionId })).toHaveLength(before);
    expect(
      text(await client.callTool({ name: "share_to_chat", arguments: { path: "notes.txt" } })),
    ).toMatch(/Shared notes\.txt/);
    await client.close();
  });

  it("revokes the session's tokens when it stops", async () => {
    await h.api("POST", `/sessions/${sessionId}/stop`);
    await waitUntil(async () => ((await initialize(token)).status === 401 ? true : undefined));
  });
});
