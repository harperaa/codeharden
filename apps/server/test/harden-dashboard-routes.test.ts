import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DashboardCount,
  DashboardHistory,
  DashboardRollup,
  DashboardSettings,
  type NewEvent,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { dashboardFile } from "../src/harden/dashboard/services-deps";
import type { Exec } from "../src/services/exec";
import { inboxItem, pr, project } from "./support/dashboard-env";
import { removeTree } from "./support/remove-tree";

const TOKEN = "t".repeat(64);
const auth = { authorization: `Bearer ${TOKEN}` };
let home: string;
let server: RunningServer;

/** No CLI exists: `gh auth token` finds nothing, so no real GitHub credential is ever read. */
const noTools: Exec = async () => ({
  code: null,
  stdout: "",
  stderr: "",
  notFound: true,
  timedOut: false,
  path: null,
});

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeharden-dashboard-api-"));
  server = await startServer({
    port: 0,
    dataDir: home,
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    exec: noTools,
    github: { sync: false },
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const api = (path: string, init: RequestInit = {}) =>
  fetch(`${server.url}/api/harden/dashboard${path}`, {
    ...init,
    headers: { ...auth, "content-type": "application/json", ...(init.headers ?? {}) },
  });

function seed(): void {
  const events: NewEvent[] = [
    {
      type: "project.created",
      sessionId: null,
      payload: { project: project("p1", { path: join(home, "p1") }) },
    },
    {
      type: "github.synced",
      sessionId: null,
      payload: {
        projectId: "p1",
        issues: [],
        prs: [pr("p1", 12), pr("p1", 61, { headBranch: "sync/2026-11-28" })],
      },
    },
    {
      type: "inbox.created",
      sessionId: null,
      payload: { item: inboxItem("q1", { kind: "question" }) },
    },
    {
      type: "inbox.created",
      sessionId: null,
      payload: { item: inboxItem("n1", { kind: "message", notify: "factory" }) },
    },
  ];
  server.store.append(events);
}

describe("/api/harden/dashboard", () => {
  it("answers the rollup, the count and the trend from the app's own projections", async () => {
    seed();
    const rollup = DashboardRollup.parse(await (await api("")).json());
    expect(rollup.items.map((i) => i.id).sort()).toEqual(["inbox:q1", "pr:p1:12", "pr:p1:61"]);
    expect(rollup.items.find((i) => i.id === "pr:p1:61")?.kind).toBe("sync_pull_request");
    // No model and no GitHub sign-in here: briefs come from the facts, authors aren't trusted.
    expect(rollup.summaries.model).toBe("none");
    // A server without the Fake provider never offers the dev preview's demo data.
    expect(rollup.devPreview).toBeUndefined();
    expect(
      rollup.items.find((i) => i.id === "pr:p1:12")?.assessment.confidence?.caps,
    ).toContainEqual(expect.objectContaining({ id: "untrusted" }));
    expect(DashboardCount.parse(await (await api("/count")).json())).toEqual({
      needsYou: 3,
      total: 3,
    });

    const history = DashboardHistory.parse(await (await api("/history?days=7")).json());
    const p1 = history.series.find((s) => s.projectId === "p1");
    expect(p1?.values.openPrs.at(-1)).toBe(2);
    expect(p1?.values.questions.at(-1)).toBe(1);
    expect(p1?.values.blockers.at(-1)).toBe(0);
  });

  it("keeps every guard through the action route", async () => {
    seed();
    const sync = await api("/actions", {
      method: "POST",
      body: JSON.stringify({ itemId: "pr:p1:61", action: "merge", head: "61".padEnd(40, "a") }),
    });
    expect(sync.status).toBe(409);
    expect(await sync.json()).toMatchObject({ error: { code: "sync_no_merge" } });
    const moved = await api("/actions", {
      method: "POST",
      body: JSON.stringify({ itemId: "pr:p1:12", action: "merge", head: "f".repeat(40) }),
    });
    // No GitHub CLI here, so the pull request's files can't be read: Merge isn't offered at all
    // and the route refuses it, whatever the request names.
    expect(moved.status).toBe(409);
    expect(await moved.json()).toMatchObject({ error: { code: "not_offered" } });
    const gone = await api("/actions", {
      method: "POST",
      body: JSON.stringify({ itemId: "pr:p1:99", action: "open" }),
    });
    expect(gone.status).toBe(404);
  });

  it("saves its settings in its own file under the home", async () => {
    const put = await api("/settings", {
      method: "PUT",
      body: JSON.stringify({ summaries: { enabled: false, dailyCap: 5 } }),
    });
    expect(DashboardSettings.parse(await put.json())).toEqual({
      summaries: { enabled: false, dailyCap: 5 },
    });
    expect(dashboardFile(server.paths.home)).toBe(join(server.paths.home, "harden-dashboard.json"));
    expect(DashboardSettings.parse(await (await api("/settings")).json()).summaries.dailyCap).toBe(
      5,
    );
  });

  it("refuses a request without the install token or a sign-in, and a session's MCP token", async () => {
    expect((await fetch(`${server.url}/api/harden/dashboard`)).status).toBe(401);
    const mcp = server.services.mcpTokens.mint({ role: "agent", sessionId: "s1", projectId: null });
    const asAgent = await fetch(`${server.url}/api/harden/dashboard`, {
      headers: { authorization: `Bearer ${mcp}` },
    });
    expect(asAgent.status).toBe(401);
  });
});
