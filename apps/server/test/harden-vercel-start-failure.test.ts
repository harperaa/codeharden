import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCloudBackendSettings, RunnerLinkExit } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetVercelDriverSeam,
  vercelDriverSeam,
} from "../src/harden/sandboxes/drivers/vercel/seam";
import { FakeVercel } from "./support/fake-vercel";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { waitUntil } from "./support/harness";

/**
 * A session's start in a Vercel sandbox when its runner is slow or never answers (the owner's
 * first real Vercel session, 2026-12-01: "The runner in ch-… did not answer within 120 s", with
 * nothing else to go on). On Vercel the runner command is detached: the first `runner-link` can
 * come before the runner listens and exits at once; the next link must still open, though the
 * API may refuse to kill a command that already finished. And when the runner never answers, the
 * session's failure says the step, the link's last error and the runner's own output, redacted.
 */

const VERCEL = "vercel-sandbox";
const TOKEN = "vcp_FAKE-start-failure-4b3a2c1d-NOT-A-REAL-TOKEN";
/** A stored sign-in value, as if pasted broken over two lines (its pieces must not show). */
const PASTED = "sk-ant-oat01-FAKEfirstHALF0123456789\nFAKEsecondHALF9876543210abcdef";

let env: LifecycleEnv;
let fake: FakeVercel;
let cloudDir: string;

beforeEach(async () => {
  cloudDir = mkdtempSync(join(tmpdir(), "harden-vercel-start-failure-"));
  fake = new FakeVercel(cloudDir);
  Object.assign(vercelDriverSeam, {
    load: true,
    clients: fake.clients,
    sleep: async () => undefined,
    recipe: () => ({
      files: [{ path: "prepare.sh", data: Buffer.from("#!/bin/sh\necho done\n") }],
      digest: "digest-start-failure",
    }),
  });
  env = await createLifecycleEnv();
  fake.now = () => env.now();
  vercelDriverSeam.now = () => env.now();
  for (const [key, value] of [
    ["harden.vercel.token", TOKEN],
    ["harden.vercel.team-id", "team_test"],
    ["harden.vercel.project-id", "prj_test"],
  ]) {
    const res = await env.call("PUT", `/settings/credentials/${key}`, { value });
    if (res.status !== 200) throw new Error(`credential: ${res.status} ${res.text}`);
  }
  const res = await env.call("PUT", "/settings", {
    defaultBackend: "local",
    backends: { [VERCEL]: defaultCloudBackendSettings(true) },
    projects: {},
  });
  if (res.status !== 200) throw new Error(`settings: ${res.status} ${res.text}`);
});

afterEach(async () => {
  await env.close();
  await fake.close();
  resetVercelDriverSeam();
  rmSync(cloudDir, { recursive: true, force: true });
});

const theBox = () => [...fake.boxes.values()][0];
const links = () =>
  fake
    .commandsOf(theBox()?.name ?? "")
    .filter((c) => c.cmd === "codeden" && c.args[0] === "runner-link");

describe("a runner that starts after the first link", () => {
  it("is linked once it listens, though the API refuses to kill the finished first link", async () => {
    let release: () => void = () => undefined;
    fake.runnerGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.killEndedFails = true;
    const started = env.started({ hardenPlacement: VERCEL });
    // The first link found no runner and ended, as on Vercel while the runner still starts.
    await waitUntil(() => links()[0]?.exitCode === RunnerLinkExit.noRunner);
    release();
    const id = await started;
    expect(env.status(id)).toBe("idle");
    // Linked by a later attempt; no finished link was asked to be killed.
    expect(links().length).toBeGreaterThan(1);
    expect(links().some((c) => c.killed)).toBe(false);
  });
});

describe("a runner that never answers", () => {
  it("fails the session with the step, the link's last error and the runner's output, redacted", async () => {
    const sandboxes = env.sandboxes;
    Object.assign(sandboxes.cloud.deps, { connectTimeoutMs: 1_500 });
    sandboxes.signIn.knownValues = async () => [PASTED];
    fake.runnerCrash = [
      "Error: Cannot find module 'node-pty'",
      `token was ${PASTED.split("\n")[1]}`,
      "    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)",
    ].join("\n");
    const result = await env.start({ hardenPlacement: VERCEL });
    if (result.status !== "started") throw new Error(`not started: ${result.status}`);
    const id = result.sessionId;
    await env.server.services.sessions.launching.get(id);
    await waitUntil(() => env.status(id) === "failed");
    const body =
      env.server.services.inbox.list({ sessionId: id }).find((i) => i.kind === "run_failed")
        ?.body ?? "";
    expect(body).toMatch(/^The runner in ch-\S+ did not answer within 2 s \(starting the session/);
    expect(body).toMatch(/Last link attempt: .*no runner is running/);
    expect(body).toContain("Cannot find module 'node-pty'");
    expect(body).not.toContain("FAKEsecondHALF");
    expect(body).not.toContain("FAKEfirstHALF");
    expect(body).not.toContain(TOKEN);
    // The sandbox was removed after its output was read.
    await waitUntil(() => fake.boxes.size === 0);
  });
});
