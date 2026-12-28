import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VerificationLearningView, VerificationSharedView } from "@codeden/contracts";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { recurCandidateKey } from "../src/harden/verification/learning-shared-rules";
import { verificationOf, verificationRoutes } from "../src/harden/verification/routes";
import { errorResponse } from "../src/routes/validate";
import { MemorySecretStore } from "../src/services/secrets";
import { removeTree } from "./support/remove-tree";
import { vCheck, vStarted } from "./support/verification-fixtures";

/**
 * The routes of lessons and checks across projects (phase 6): using a lesson in all projects,
 * retiring it in one, and a project's decision on a shared check change what reaches prompts, so
 * another device is refused (403 `this_computer_only`) and nothing is recorded.
 */

const HERE = "127.0.0.1";
const PHONE = "192.168.1.20";

let base: string;
let server: RunningServer;
let app: Hono;
let ids: string[];

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "verification-shared-routes-"));
  const home = mkdtempSync(join(base, "home-"));
  server = await startServer({
    port: 0,
    dataDir: home,
    token: "f".repeat(64),
    runner: false,
    enableFakeProvider: true,
    secrets: new MemorySecretStore(),
    checkSetupOnStart: false,
    userHome: home,
    github: { sync: false },
  });
  app = new Hono()
    .onError((e, c) => errorResponse(e, c))
    .route("/verification", verificationRoutes(server.services));
  ids = [];
  for (const n of [1, 2]) {
    const project = await server.services.projects.create({
      source: { type: "local", path: mkdtempSync(join(base, `project-${n}-`)) },
    });
    ids.push(project.project.id);
  }
  // `lint` failed on three runs in each project today: offered for all projects.
  const db = verificationOf(server.services).db;
  const at = new Date().toISOString();
  let pr = 0;
  for (const projectId of ids) {
    for (let k = 0; k < 3; k++) {
      pr += 1;
      const run = vStarted({ id: `run-${pr}`, projectId, prNumber: pr, startedAt: at });
      db.append({ projectId, at, kind: "run.started", payload: run });
      db.append({
        projectId,
        at,
        kind: "check.finished",
        payload: vCheck({
          id: `check-${pr}`,
          projectId,
          runId: run.id,
          prNumber: pr,
          headSha: run.headSha,
          state: "fail",
          cause: "lint",
          finishedAt: at,
        }),
      });
    }
  }
});

afterEach(async () => {
  await server.close();
  await removeTree(base);
});

async function call(method: string, path: string, body?: unknown, peer = HERE) {
  const res = await app.request(
    `/verification${path}`,
    {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    { incoming: { socket: { remoteAddress: peer } } },
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const written = () =>
  verificationOf(server.services).db.records({
    kinds: ["global_lesson.recorded", "global_lesson.changed", "proposal.changed"],
  }).length;

describe("shared routes", () => {
  it("refuse every action from another device, recording nothing; reading is allowed", async () => {
    const key = recurCandidateKey("lint");
    for (const [path, body] of [
      ["/shared/lessons", { candidate: key, text: "Run the linter before pushing." }],
      ["/shared/lessons/g1/retire", { projectId: ids[0] }],
      ["/shared/lessons/g1/withdraw", {}],
      [`/projects/${ids[0]}/shared-checks/p1/decision`, { decision: "decline", reason: "No." }],
    ] as const) {
      const phone = await call("POST", path, body, PHONE);
      expect(phone.status, path).toBe(403);
      expect(phone.body, path).toMatchObject({ error: { code: "this_computer_only" } });
    }
    expect(written()).toBe(0);
    const view = VerificationSharedView.parse(
      (await call("GET", "/shared", undefined, PHONE)).body,
    );
    expect(view.candidates.map((c) => c.key)).toEqual([key]);
    expect(view.lessons).toEqual([]);
  });

  it("confirm on this computer; a decision needs its reason or issue", async () => {
    const confirmed = await call("POST", "/shared/lessons", {
      candidate: recurCandidateKey("lint"),
      text: "Run the linter before pushing.",
    });
    expect(confirmed.status).toBe(200);
    const view = VerificationSharedView.parse(confirmed.body);
    expect(view.lessons[0]?.lesson.text).toBe("Run the linter before pushing.");
    expect(view.candidates).toEqual([]);
    const unknown = await call("POST", "/shared/lessons", { candidate: "lesson:x", text: "Hi." });
    expect(unknown.status).toBe(404);
    const noReason = await call("POST", `/projects/${ids[0]}/shared-checks/p1/decision`, {
      decision: "decline",
    });
    expect(noReason.status).toBe(400);
    const noIssue = await call("POST", `/projects/${ids[0]}/shared-checks/p1/decision`, {
      decision: "adopt",
    });
    expect(noIssue.status).toBe(400);
    const missing = await call("POST", `/projects/${ids[0]}/shared-checks/p1/decision`, {
      decision: "decline",
      reason: "No.",
    });
    expect(missing.status).toBe(404);
    const learning = await call("GET", `/projects/${ids[1]}/learning`);
    expect(VerificationLearningView.parse(learning.body).sharedChecks).toEqual([]);
  });
});
