import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, type StartServerOptions, startServer } from "../src";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { fakeSandboxesRoot } from "../src/harden/sandboxes/registry";
import { type Exec, runTool } from "../src/services/exec";
import { listSessionFiles, readSessionFile } from "../src/services/files/session-files";
import type { GitBroker } from "../src/services/git-broker";
import { FakeGithub } from "./support/fake-github";
import { waitUntil } from "./support/harness";
import { storedReply } from "./support/link-turn";
import { removeTree } from "./support/remove-tree";

/**
 * Cloud sandboxes phase C1 (#64, `docs/codeharden-cloud-sandboxes.md` §3): a project on the
 * `fake-sandbox` backend gets a sandbox of its own per agent session, made by the fake driver:
 * a runner in this process with its own home, reached only through `codeden runner-link`'s
 * code. Everything goes through upstream's `SandboxService` path, wrapped.
 */

const TOKEN = "c".repeat(64);
const BACKEND = "fake-sandbox";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
/** git for real, `gh auth token` for the fake GitHub; every other tool is missing. */
const tools: Exec = (command, args, opts) => {
  if (command === "git") return runTool(command, args, opts);
  if (command === "gh" && args[0] === "auth") {
    return Promise.resolve({
      code: 0,
      stdout: "tok-1\n",
      stderr: "",
      notFound: false,
      timedOut: false,
      path: "gh",
    });
  }
  return Promise.resolve({
    code: null,
    stdout: "",
    stderr: "",
    notFound: true,
    timedOut: false,
    path: null,
  });
};

let base: string;
let serverHome: string;
let bare: string;
let work: string;
let gh: FakeGithub;
let server: RunningServer;
let projectId: string;

function serverOptions(): StartServerOptions {
  const gitBroker: GitBroker = {
    cloneUrl: async () => bare,
    credentialFor: async () => undefined,
    credentialForProject: async () => undefined,
  };
  return {
    port: 0,
    dataDir: serverHome,
    token: TOKEN,
    runner: false,
    enableFakeProvider: true,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: serverHome,
    exec: tools,
    github: { sync: false, fetch: gh.fetch, baseUrl: "https://api.github.test" },
    gitBroker,
  };
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function startSession(text: string): Promise<string> {
  const started = await api("POST", "/sessions", {
    projectId,
    provider: "fake",
    input: { text, attachments: [] },
  });
  expect(started.body.status).toBe("started");
  const id = started.body.sessionId as string;
  await server.services.sessions.launching.get(id);
  return id;
}

const recordOf = (sessionId: string) =>
  server.runners.list().find((r) => r.sessionId === sessionId);

function replies(sessionId: string): string[] {
  return server.store
    .listAfter(0, 100_000, [sessionId])
    .filter((e) => e.type === "agent.item.completed")
    .map((e) => (e.payload as { item?: { kind?: string; text?: string } }).item)
    .filter((item) => item?.kind === "assistant_message")
    .map((item) => item?.text ?? "");
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "codeharden-cloud-"));
  serverHome = mkdtempSync(join(base, "server-"));
  bare = mkdtempSync(join(base, "origin-"));
  work = mkdtempSync(join(base, "project-"));
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(work, "init", "-q", "-b", "main");
  git(work, "config", "user.name", "Test");
  git(work, "config", "user.email", "test@example.com");
  writeFileSync(join(work, "README.md"), "# in the cloud\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "initial");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  // A GitHub project (the fake GitHub's acme/widgets); the broker clones it from `bare`.
  git(work, "remote", "set-url", "origin", "https://github.com/acme/widgets.git");
  gh = new FakeGithub();

  server = await startServer(serverOptions());
  const { project } = await server.services.projects.create({
    source: { type: "local", path: work },
  });
  expect(project.kind).toBe("github");
  projectId = project.id;
  const patched = await api("PATCH", `/projects/${projectId}`, {
    execution: { backend: BACKEND },
  });
  expect(patched.status).toBe(200);
  expect(patched.body.execution).toEqual({ backend: BACKEND });
  fakeSandboxCloud.calls = [];
});

afterEach(async () => {
  await server.close();
  await fakeSandboxCloud.reset();
  await removeTree(base);
});

describe("sessions in a project on the fake cloud backend", () => {
  it("lists the backend with Docker and local", async () => {
    const { body } = await api("GET", `/execution/backends?projectId=${projectId}`);
    const backends = body.backends as Array<{ backend: string; available: boolean }>;
    expect(backends.map((b) => b.backend)).toEqual(["local", "docker", BACKEND]);
    expect(backends[2]?.available).toBe(true);
  });

  it("run in a sandbox of their own: clone, turn, files, diff, MCP and a pull request", async () => {
    const id = await startSession("hello from the cloud");
    const record = recordOf(id);
    expect(record).toMatchObject({ backend: BACKEND, projectId, state: "connected" });
    const name = record?.sandboxRef as string;
    expect(name).toBe(`ch-${record?.id}`);
    expect(fakeSandboxCloud.calls).toEqual(
      expect.arrayContaining(["test", "prepare", `create ${name}`, `start ${name}`]),
    );
    const sandbox = fakeSandboxCloud.sandboxes.get(name);
    expect(sandbox?.spec).toMatchObject({ recordId: record?.id, sessionId: id, fake: true });
    expect(relative(fakeSandboxesRoot(serverHome), sandbox?.home as string)).toBe(name);

    // A clone inside the sandbox's home, from the bare repository.
    const session = server.services.sessionRepo.get(id);
    expect(session.runnerId).toBe(record?.runnerId);
    expect(session.worktreePath).toBeNull();
    expect(relative(join(sandbox?.home as string, "ws"), session.cwd)).not.toMatch(/^\.\./);
    expect(git(session.cwd, "remote", "get-url", "origin")).toBe(bare);

    // A turn over the link.
    await waitUntil(() => server.services.sessionRepo.get(id).status === "idle");
    expect(storedReply(server, id).completed).toContain("hello from the cloud");

    // Files, read through the runner.
    const files = server.services.workspaceFs(server.services.sessionRepo.get(id));
    expect(files.remote).toBe(true);
    expect((await listSessionFiles(files)).entries.map((e) => e.path)).toContain("README.md");
    expect((await readSessionFile(files, "README.md")).content).toMatch(/^# in the cloud\r?\n$/);

    // A checkpoint diff of what changed in the sandbox.
    writeFileSync(join(session.cwd, "notes.md"), "found it\n");
    await waitUntil(() => server.services.workbench.checkpoints(id).length > 0);
    const diff = await server.services.workbench.diff(id, { kind: "session" });
    expect(diff.files.map((f) => f.path)).toContain("notes.md");

    // An agent's MCP call through the sandbox runner's proxy and the link: a pull request.
    const proxy = server.runners.client(record?.id as string)?.mcpProxyUrl as string;
    expect(proxy).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const mcpToken = server.services.mcpTokens.mint({ role: "agent", sessionId: id, projectId });
    const agent = new Client({ name: "agent", version: "0.0.0" });
    await agent.connect(
      new StreamableHTTPClientTransport(new URL(proxy), {
        requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
      }),
    );
    git(session.cwd, "config", "user.name", "Test");
    git(session.cwd, "config", "user.email", "test@example.com");
    const opened = await agent.callTool({
      name: "create_pull_request",
      arguments: { title: "docs: notes", commitMessage: "docs: notes" },
    });
    await agent.close();
    const text = (opened.content as Array<{ text?: string }>)[0]?.text ?? "";
    expect(opened.isError ?? false, text).toBe(false);
    expect(text).toMatch(/^Opened pull request #\d+/);
    const branch = server.services.sessionRepo.get(id).branch as string;
    expect(git(bare, "rev-parse", branch)).toBe(git(session.cwd, "rev-parse", "HEAD"));
    const posted = gh.requests.find((r) => r.method === "POST" && r.path.endsWith("/pulls"));
    expect(posted?.body).toMatchObject({ title: "docs: notes", head: branch });
  });

  it("re-link to the same sandbox after the server's process restarts", async () => {
    const id = await startSession("before the restart");
    await waitUntil(() => server.services.sessionRepo.get(id).status === "idle");
    const record = recordOf(id);
    const name = record?.sandboxRef as string;
    await server.close();

    // The process ends: the sandboxes' runners, links and everything the fake provider held in
    // memory are gone; only the disks stay. The next server finds the sandbox there, stopped,
    // resumes it and starts its runner again on the same home.
    await fakeSandboxCloud.loseProcess();
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
    fakeSandboxCloud.calls = [];
    server = await startServer(serverOptions());
    await server.services.sandboxes.reattached;
    expect(fakeSandboxCloud.calls.slice(0, 4)).toEqual([
      `get ${name}`,
      `resume ${name}`,
      `start ${name}`,
      `exec ${name}`,
    ]);
    const client = server.runners.client(record?.id as string);
    await waitUntil(() => client?.status.state === "connected");
    expect(client?.status.runnerId).toBe(record?.runnerId);

    await server.services.sessions.send(id, {
      input: { text: "after the restart", attachments: [] },
      whenBusy: "queue",
    });
    await waitUntil(() => replies(id).some((t) => t.includes("after the restart")));
    expect(server.services.sessionRepo.get(id).runnerId).toBe(record?.runnerId);
    expect(fakeSandboxCloud.calls.some((c) => c.startsWith("create "))).toBe(false);
    expect(fakeSandboxCloud.sandboxes.size).toBe(1);
    // Resumed from the ack position: the turn before the restart isn't replayed into the log.
    expect(replies(id).filter((t) => t.includes("before the restart"))).toHaveLength(1);
  });

  it("keep a sandbox with unpushed work on archive and remove a clean one", async () => {
    const dirty = await startSession("archive me later");
    await waitUntil(() => server.services.sessionRepo.get(dirty).status === "idle");
    const dirtyName = recordOf(dirty)?.sandboxRef as string;
    writeFileSync(join(server.services.sessionRepo.get(dirty).cwd, "draft.md"), "draft\n");

    const kept = await server.services.worktreeCleanup.archive(dirty);
    expect(kept.worktree).toMatchObject({
      status: "kept_changes",
      message:
        "The container's clone has uncommitted changes in 1 file, so the container and its volume were kept",
    });
    expect(fakeSandboxCloud.sandboxes.has(dirtyName)).toBe(true);

    const forced = await server.services.worktreeCleanup.archive(dirty, { force: true });
    expect(forced.worktree).toMatchObject({
      status: "removed",
      message: "Deleted with the container: uncommitted changes in 1 file",
    });
    expect(fakeSandboxCloud.sandboxes.has(dirtyName)).toBe(false);
    expect(recordOf(dirty)?.state).toBe("deleted");

    const clean = await startSession("nothing to keep");
    await waitUntil(() => server.services.sessionRepo.get(clean).status === "idle");
    const cleanName = recordOf(clean)?.sandboxRef as string;
    const home = fakeSandboxCloud.sandboxes.get(cleanName)?.home as string;
    const removed = await server.services.worktreeCleanup.archive(clean);
    expect(removed.worktree).toMatchObject({ status: "removed", message: null });
    expect(fakeSandboxCloud.sandboxes.has(cleanName)).toBe(false);
    expect(existsSync(home)).toBe(false);
    expect(server.runners.client(recordOf(clean)?.id as string)).toBeUndefined();
  });

  it("fail with nothing left behind when the sandbox can't be made", async () => {
    fakeSandboxCloud.failCreate = new Error("quota exceeded");
    const id = await startSession("never runs");
    expect(server.services.sessionRepo.get(id).status).toBe("failed");
    expect(server.services.sessionRepo.get(id).runnerId).toBeNull();
    expect(recordOf(id)).toBeUndefined();
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
  });
});

describe("the fake backend without the Fake provider", () => {
  it("is neither listed nor selectable", async () => {
    await server.close();
    server = await startServer({
      ...serverOptions(),
      dataDir: mkdtempSync(join(base, "plain-")),
      enableFakeProvider: false,
    });
    const { body } = await api("GET", "/execution/backends");
    const ids = (body.backends as Array<{ backend: string }>).map((b) => b.backend);
    // Vercel (C7) is listed, off; the scripted backend isn't.
    expect(ids).toEqual(["local", "docker", "vercel-sandbox"]);

    const { project } = await server.services.projects.create({
      source: { type: "local", path: work },
    });
    const refused = await api("PATCH", `/projects/${project.id}`, {
      execution: { backend: BACKEND },
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain("backend_unavailable");
  });
});
