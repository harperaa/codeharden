/**
 * The server half of the sandbox trial (`run.mjs`): the app's server from source over the trial's
 * own home, with fake services only. The Fake provider (no built-in agents), the scripted cloud
 * backend with public ports on, a scripted GitHub as the server's GitHub transport, an in-memory
 * keychain holding only a fake GitHub token, git and Node's tools only (no `gh`, `vercel` or
 * `docker`), clones from a local bare repository, and no network: `fetch` reaches loopback only.
 * Then the project, once, and the trial's control endpoint.
 */
import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { fakeSandboxCloud } from "../../../apps/server/src/harden/sandboxes/drivers/fake-cloud";
import { ensureHome } from "../../../apps/server/src/paths";
import { startServer } from "../../../apps/server/src/server";
import { runTool } from "../../../apps/server/src/services/exec";
import type { GitBroker } from "../../../apps/server/src/services/git-broker";
import { sameRealPath } from "../../../apps/server/src/services/projects/detect";
import { MemorySecretStore } from "../../../apps/server/src/services/secrets";
import { ensureInstallToken } from "../../../apps/server/src/token";
import { startControl } from "./control-server";
import { TRIAL_GITHUB_TOKEN, TrialGithub } from "./fake-github";
import { trialControls } from "./trial-controls";
import { trialExec, trialLocate } from "./trial-exec";
import { TRIAL_REMOTE, trialPaths } from "./trial-files.mjs";

const root = process.env.TRY_SANDBOXES_ROOT;
const port = Number(process.env.CODEDEN_PORT);
const webPort = Number(process.env.TRY_SANDBOXES_WEB_PORT);
if (!root || !process.env.CODEDEN_HOME || !Number.isInteger(port) || !Number.isInteger(webPort)) {
  throw new Error("Start this through scripts/harden/try-sandboxes/run.mjs.");
}
const paths = trialPaths(root);
if (process.env.CODEDEN_HOME !== paths.home)
  throw new Error("The trial runs over its own home only.");
const log = (m: string) => console.log(`[try-sandboxes] ${m}`);

// No network: anything that would fetch beyond this machine fails here instead.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
  );
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    return Promise.reject(new Error(`the sandbox trial has no network (asked for ${url.host})`));
  }
  return realFetch(input, init);
};
const offline: typeof fetch = async (input) => {
  throw new Error(`the sandbox trial has no network (asked for ${String(input)})`);
};

// The scripted backend may open public ports: a link is the gate's port on loopback.
fakeSandboxCloud.allowPublicPorts();
const github = new TrialGithub(paths.bare);
// An in-memory keychain with a fake GitHub token only; nothing reaches the OS keychain.
const secrets = new MemorySecretStore();
await secrets.set("github.token", TRIAL_GITHUB_TOKEN);
const exec = trialExec(runTool);
const gitBroker: GitBroker = {
  cloneUrl: async () => paths.bare,
  credentialFor: async () => undefined,
  credentialForProject: async () => undefined,
};

const server = await startServer({
  port,
  dataDir: paths.home,
  token: ensureInstallToken(ensureHome(paths.home).token),
  enableFakeProvider: true,
  builtinProviders: false,
  secrets,
  exec,
  locate: trialLocate(exec),
  refreshPath: async () => undefined,
  userHome: paths.user,
  projectsDir: paths.projects,
  github: { fetch: github.fetch, baseUrl: "https://api.github.test" },
  updates: { fetch: offline },
  gitBroker,
  allowedOrigins: [`http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`],
  log: (m) => console.log(`[codeharden] ${m}`),
});

let project = "widgets: already there";
const known = server.services.projects
  .list({ includeArchived: true })
  .find((p) => sameRealPath(p.path, paths.project) && p.archivedAt === null);
if (!known) {
  try {
    const made = await server.services.projects.create({
      source: { type: "local", path: paths.project },
    });
    project = `${made.project.name}: added as a ${made.project.kind === "github" ? "GitHub" : made.project.kind} project`;
  } catch (error) {
    project = `widgets couldn't be added (${String(error)}); add ${paths.project} by hand`;
  }
}

const control = await startControl(trialControls(server, log));
writeFileSync(paths.control, `${JSON.stringify({ url: control.url, token: control.token })}\n`, {
  mode: 0o600,
});

console.log(
  [
    "",
    "================ CodeHarden sandbox trial ================",
    "A local trial with FAKE services only:",
    "  - the Fake provider (no real agent, no built-in providers)",
    "  - scripted sandboxes (each one a runner inside this process), public ports on",
    "  - a scripted GitHub (nothing reaches github.com; no gh sign-in is read)",
    "  - an in-memory keychain (the OS keychain is never touched)",
    `  - a local bare repository standing in for ${TRIAL_REMOTE}`,
    "",
    `  UI       http://127.0.0.1:${webPort}   (Vite adds the trial's install token, as with pnpm dev)`,
    `  API      ${server.url}`,
    `  Home     ${paths.home}`,
    `  Project  ${project} (${paths.project})`,
    "",
    "  Control (another terminal, from the checkout):",
    "    node scripts/harden/try-sandboxes/control.mjs status",
    "    node scripts/harden/try-sandboxes/control.mjs skip <minutes>",
    "    node scripts/harden/try-sandboxes/control.mjs hold <sessionId>",
    `  Endpoint ${control.url}  token ${control.token}  (also in ${paths.control})`,
    "",
    "  Stop with Ctrl+C: the server, its runner, the sandboxes and Vite stop together.",
    "===========================================================",
    "",
  ].join("\n"),
);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void (async () => {
    await control.close().catch(() => undefined);
    await rm(paths.control, { force: true });
    await server.close({ stopRunner: true }).catch((error: unknown) => log(String(error)));
    await fakeSandboxCloud.loseProcess().catch(() => undefined);
    process.exit(0);
  })();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
