import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  type DevPreviewServerList,
  type DevPreviewState,
  devPreviewSessionKey,
  StartSessionRequest,
} from "@codeden/contracts";
import { type RunningRunner, startRunner } from "@codeden/runner";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { type Exec, runTool } from "../src/services/exec";
import type { GitBroker } from "../src/services/git-broker";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";
import {
  devPreviewCaller,
  type SandboxPreviewSeam,
  sandboxPreviewSeam,
} from "./support/sandbox-preview-seam";
import { ScriptedBackend } from "./support/scripted-backend";

/**
 * Cloud sandboxes phase C5 for a Docker session: the same runner-side preview as a cloud
 * sandbox's, in the container's clone, through the container's runner. The backend is scripted
 * (no Docker in `pnpm test`): its "container" is an in-process runner with backend `docker`.
 */

const TOKEN = "e".repeat(64);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
const gitOnly: Exec = (command, args, opts) =>
  command === "git"
    ? runTool(command, args, opts)
    : Promise.resolve({
        code: null,
        stdout: "",
        stderr: "",
        notFound: true,
        timedOut: false,
        path: null,
      });

let base: string;
let runnerHome: string;
let runner: RunningRunner;
let server: RunningServer;
let projectId: string;
let seam: SandboxPreviewSeam;
let call: ReturnType<typeof devPreviewCaller>;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "codeharden-preview-docker-"));
  const serverHome = mkdtempSync(join(base, "server-"));
  runnerHome = mkdtempSync(join(base, "container-"));
  const bare = mkdtempSync(join(base, "origin-"));
  const work = mkdtempSync(join(base, "project-"));
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(work, "init", "-q", "-b", "main");
  git(work, "config", "user.name", "Test");
  git(work, "config", "user.email", "test@example.com");
  writeFileSync(join(work, "README.md"), "# previewed\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "initial");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  git(work, "remote", "set-url", "origin", "https://github.com/codeden-test/previewed.git");
  seam = sandboxPreviewSeam();
  seam.attach(runnerHome);
  runner = await startRunner({
    home: runnerHome,
    enableFakeProvider: true,
    builtinProviders: false,
    backend: "docker",
  });
  const gitBroker: GitBroker = {
    cloneUrl: async () => bare,
    credentialFor: async () => undefined,
    credentialForProject: async () => undefined,
  };
  server = await startServer({
    port: 0,
    dataDir: serverHome,
    token: TOKEN,
    runner: false,
    enableFakeProvider: true,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: serverHome,
    exec: gitOnly,
    github: { sync: false },
    gitBroker,
    executionBackends: { docker: new ScriptedBackend(runnerHome) },
  });
  const { project } = await server.services.projects.create({
    source: { type: "local", path: work },
  });
  projectId = project.id;
  await server.services.projects.update(projectId, { execution: { backend: "docker" } });
  call = devPreviewCaller(server.services);
});

afterEach(async () => {
  await server.close();
  await runner.close();
  seam.detach();
  await removeTree(base);
});

async function dockerSession(): Promise<string> {
  const started = await server.services.sessions.start(
    StartSessionRequest.parse({
      projectId,
      provider: "fake",
      input: { text: "hello from a container", attachments: [] },
    }),
  );
  if (started.status !== "started") throw new Error(`not started: ${started.status}`);
  await server.services.sessions.launching.get(started.sessionId);
  await waitUntil(() => server.services.sessionRepo.get(started.sessionId).status === "idle");
  return started.sessionId;
}

describe("a dev preview in a Docker session", () => {
  it("runs in the container's clone, shows on the strip and the Dev Servers page, and stops from both", async () => {
    const id = await dockerSession();
    const session = server.services.sessionRepo.get(id);
    expect(session.worktreePath).toBeNull();
    expect(relative(runnerHome, session.cwd)).not.toMatch(/^\.\./);

    const before = (await call("GET", `/sessions/${id}`)).body as DevPreviewState;
    expect(before).toMatchObject({ unavailable: null, sandbox: { label: "Docker" } });
    const put = await call("PUT", `/projects/${projectId}`, {
      command: "run-dev",
      prepareCommand: "install-deps",
      confirm: true,
    });
    expect(put.status).toBe(200);
    expect((await call("POST", `/sessions/${id}/start`)).body.status).toBe("preparing");

    await waitUntil(() => seam.procs.length > 0);
    const prepare = seam.procs[0];
    expect(prepare?.spec).toMatchObject({ command: "install-deps", cwd: session.cwd });
    // The prepare command ends well: the dev command follows, as on this computer.
    prepare?.exit(0);
    await waitUntil(() => seam.procs.length > 1);
    const dev = seam.procs[1];
    expect(dev?.spec.command).toBe("run-dev");
    seam.listening.add(Number(dev?.spec.env.PORT));
    await waitUntil(async () => {
      await server.services.devPreview.tick();
      return ((await call("GET", `/sessions/${id}`)).body as DevPreviewState).status === "running";
    });

    const list = (await call("GET", "/servers")).body as DevPreviewServerList;
    expect(
      list.servers.map((s) => [s.state.key, s.state.sandbox?.label, s.sessionTitle !== null]),
    ).toEqual([[devPreviewSessionKey(id), "Docker", true]]);
    await call("POST", "/servers/stop-all");
    expect(dev?.stopped).toBe(true);
    expect(((await call("GET", `/sessions/${id}`)).body as DevPreviewState).enabled).toBe(false);

    await call("POST", `/sessions/${id}/start`);
    await waitUntil(() => seam.running().length > 0);
    await call("POST", `/sessions/${id}/stop`);
    expect(seam.running()).toHaveLength(0);
  });
});
