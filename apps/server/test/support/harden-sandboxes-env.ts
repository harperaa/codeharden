import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { type RunningServer, startServer } from "../../src";
import { fakeSandboxCloud } from "../../src/harden/sandboxes/drivers/fake";
import { hardenSandboxRoutes } from "../../src/harden/sandboxes/routes";
import { errorResponse } from "../../src/routes/validate";
import { type Exec, runTool } from "../../src/services/exec";
import type { GitBroker } from "../../src/services/git-broker";
import { FakeGithub } from "./fake-github";
import { removeTree } from "./remove-tree";

/**
 * A server with the Fake provider and the scripted cloud backend, a GitHub project whose clone
 * comes from a local bare repository, and the Sandboxes page's routes callable as this
 * computer or as another device (cloud sandboxes, phase C2).
 */

export const SANDBOX_TOKEN = "e".repeat(64);
export const FAKE = "fake-sandbox";
/** Peers: this computer, and a phone on the LAN. */
export const HERE = "127.0.0.1";
export const PHONE = "192.168.1.20";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

/** git for real, `gh auth token` for the fake GitHub; every other tool is missing. */
const tools: Exec = (command, args, opts) => {
  if (command === "git") return runTool(command, args, opts);
  const found = command === "gh" && args[0] === "auth";
  return Promise.resolve({
    code: found ? 0 : null,
    stdout: found ? "tok-1\n" : "",
    stderr: "",
    notFound: !found,
    timedOut: false,
    path: found ? "gh" : null,
  });
};

export interface SandboxesEnv {
  server: RunningServer;
  home: string;
  projectId: string;
  /** Every line the server logged. */
  logs: string[];
  /** Call the page's routes (`/api/harden/sandboxes` without the prefix) from `peer`. */
  call(
    method: string,
    path: string,
    body?: unknown,
    peer?: string,
  ): Promise<{ status: number; body: unknown; text: string }>;
  close(): Promise<void>;
}

export async function createSandboxesEnv(
  opts: { prepareHome?: (home: string) => void } = {},
): Promise<SandboxesEnv> {
  const base = mkdtempSync(join(tmpdir(), "codeharden-sandboxes-page-"));
  const home = mkdtempSync(join(base, "server-"));
  opts.prepareHome?.(home);
  const bare = mkdtempSync(join(base, "origin-"));
  const work = mkdtempSync(join(base, "project-"));
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(work, "init", "-q", "-b", "main");
  git(work, "config", "user.name", "Test");
  git(work, "config", "user.email", "test@example.com");
  writeFileSync(join(work, "README.md"), "# widgets\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "initial");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "-q", "origin", "main");
  git(work, "remote", "set-url", "origin", "https://github.com/acme/widgets.git");
  const gh = new FakeGithub();
  const gitBroker: GitBroker = {
    cloneUrl: async () => bare,
    credentialFor: async () => undefined,
    credentialForProject: async () => undefined,
  };
  const logs: string[] = [];
  const server = await startServer({
    port: 0,
    dataDir: home,
    token: SANDBOX_TOKEN,
    runner: false,
    enableFakeProvider: true,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: home,
    exec: tools,
    github: { sync: false, fetch: gh.fetch, baseUrl: "https://api.github.test" },
    gitBroker,
    log: (message) => logs.push(message),
  });
  const { project } = await server.services.projects.create({
    source: { type: "local", path: work },
  });
  const app = new Hono()
    .onError((e, c) => errorResponse(e, c))
    .route("/", hardenSandboxRoutes(server.services));
  return {
    server,
    home,
    projectId: project.id,
    logs,
    async call(method, path, body, peer = HERE) {
      const res = await app.request(
        path,
        {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        { incoming: { socket: { remoteAddress: peer } } },
      );
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, text };
    },
    async close() {
      await server.close();
      await fakeSandboxCloud.reset();
      await removeTree(base);
    },
  };
}
