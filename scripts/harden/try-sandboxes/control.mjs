#!/usr/bin/env node
// The sandbox trial's control commands (`pnpm harden:try-sandboxes` must be running):
//
//   node scripts/harden/try-sandboxes/control.mjs status
//   node scripts/harden/try-sandboxes/control.mjs skip <minutes>     move the sandbox clock ahead, then tick
//   node scripts/harden/try-sandboxes/control.mjs hold <sessionId>   a security hold, as the ref watch raises one
//
// It reads the endpoint and its token from `.codeden-dev/try-sandboxes/control.json`, which the
// trial writes while it runs, and talks to nothing else.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { trialRoot } from "./trial-files.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const file = join(trialRoot(repo), "control.json");
const usage = "usage: control.mjs status | skip <minutes> | hold <sessionId>";

const [command, arg] = process.argv.slice(2);
let request;
if (command === "status") request = { method: "GET", path: "/status" };
else if (command === "skip" && arg && Number(arg) > 0) {
  request = { method: "POST", path: "/skip", body: { minutes: Number(arg) } };
} else if (command === "hold" && arg) {
  request = { method: "POST", path: "/hold", body: { sessionId: arg } };
} else {
  console.error(usage);
  process.exit(2);
}

let endpoint;
try {
  endpoint = JSON.parse(readFileSync(file, "utf8"));
} catch {
  console.error(
    `control: no trial is running (${file} is missing); start pnpm harden:try-sandboxes`,
  );
  process.exit(1);
}
const url = new URL(request.path, endpoint.url);
if (url.hostname !== "127.0.0.1") {
  console.error("control: the endpoint must be on 127.0.0.1");
  process.exit(1);
}
try {
  const res = await fetch(url, {
    method: request.method,
    headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
    body: request.body ? JSON.stringify(request.body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  (res.ok ? console.log : console.error)(text.trimEnd());
  process.exit(res.ok ? 0 : 1);
} catch (error) {
  console.error(
    `control: the trial didn't answer: ${error instanceof Error ? error.message : error}`,
  );
  process.exit(1);
}
