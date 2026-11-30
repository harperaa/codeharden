#!/usr/bin/env node
// A safe local trial of cloud sandboxes (`pnpm harden:try-sandboxes`): the server and the web app
// of this checkout, from source, over a home of their own in `.codeden-dev/try-sandboxes/`, with
// fake services only (`server.ts` says which). Ports are free ones the system gives. It refuses
// to run over a real install's home. Development aid only: nothing under `apps/` or `packages/`
// imports this folder, and the published package doesn't contain it.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HARDEN_HOME_DIRNAME,
  UPSTREAM_HOME_DIRNAME,
} from "../../../packages/contracts/src/harden-channel.ts";
import { trialHomeRefusal } from "./home-guard.mjs";
import { prepareTrial, trialEnv, trialPaths, trialRoot } from "./trial-files.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const paths = trialPaths(trialRoot(repo));

// The trial's whole folder and its home, so neither can be a real install's.
for (const folder of [paths.root, paths.home]) {
  const refusal = trialHomeRefusal({
    home: folder,
    envHome: process.env.CODEDEN_HOME,
    userHome: homedir(),
    protectedDirs: [HARDEN_HOME_DIRNAME, UPSTREAM_HOME_DIRNAME],
  });
  if (refusal) {
    console.error(`try-sandboxes: refused: ${refusal}.`);
    if (!process.env.TRY_SANDBOXES_DIR) {
      console.error(
        "try-sandboxes: this checkout is inside a real home (a session's worktree?): run the trial from a checkout outside it, or set TRY_SANDBOXES_DIR to a folder of its own outside both homes.",
      );
    }
    process.exit(2);
  }
}

// One server per home. A second one over the same database would break both.
try {
  const lock = JSON.parse(readFileSync(join(paths.home, "server.json"), "utf8"));
  const health = await fetch(`http://127.0.0.1:${Number(lock.port)}/api/health`, {
    signal: AbortSignal.timeout(1_500),
  });
  if (health.ok) {
    console.error(`try-sandboxes: a trial already runs over ${paths.home} (port ${lock.port}).`);
    process.exit(2);
  }
} catch {
  // No lock file, or nothing answers on its port: the home is free.
}

/** A port the system says is free on loopback now. */
function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}
const apiPort = await freePort();
let webPort = await freePort();
while (webPort === apiPort) webPort = await freePort();

const env = trialEnv(paths);
for (const line of prepareTrial(paths, env)) console.log(`try-sandboxes: made ${line}`);

const serverEnv = {
  ...env,
  CODEDEN_HOME: paths.home,
  CODEDEN_PORT: String(apiPort),
  TRY_SANDBOXES_ROOT: paths.root,
  TRY_SANDBOXES_WEB_PORT: String(webPort),
};
// Vite only proxies to the server and reads the trial's install token for it.
const webEnv = {
  ...process.env,
  CODEDEN_HOME: paths.home,
  CODEDEN_SERVER_URL: `http://127.0.0.1:${apiPort}`,
};

const children = [
  spawn(
    process.execPath,
    ["--import", "tsx", join(repo, "scripts/harden/try-sandboxes/server.ts")],
    { cwd: join(repo, "apps/server"), env: serverEnv, stdio: "inherit" },
  ),
  spawn(
    process.execPath,
    [
      join(repo, "apps/web/node_modules/vite/bin/vite.js"),
      "--port",
      String(webPort),
      "--strictPort",
      "--host",
      "127.0.0.1",
    ],
    { cwd: join(repo, "apps/web"), env: webEnv, stdio: "inherit" },
  ),
];

let ending = false;
function end(code) {
  if (ending) return;
  ending = true;
  for (const child of children) child.kill("SIGTERM");
  const left = () => children.filter((c) => c.exitCode === null && c.signalCode === null);
  const done = () => left().length === 0 && process.exit(code);
  for (const child of children) child.once("exit", done);
  done();
  setTimeout(() => {
    for (const child of left()) child.kill("SIGKILL");
    process.exit(code);
  }, 15_000).unref();
}

for (const child of children) {
  child.once("exit", (code) => end(code ?? 1));
  child.once("error", (error) => {
    console.error(`try-sandboxes: ${error.message}`);
    end(1);
  });
}
process.on("SIGINT", () => end(0));
process.on("SIGTERM", () => end(0));
console.log(
  `try-sandboxes: starting (web http://127.0.0.1:${webPort}, api http://127.0.0.1:${apiPort}, home ${paths.home}); the trial's banner follows once the server is up`,
);
