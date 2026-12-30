import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VerificationLearningView, type VerificationProposal } from "@codeden/contracts";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { verificationOf, verificationRoutes } from "../src/harden/verification/routes";
import { errorResponse } from "../src/routes/validate";
import { MemorySecretStore } from "../src/services/secrets";
import { removeTree } from "./support/remove-tree";
import { vLesson, vStarted } from "./support/verification-fixtures";

/**
 * The learning loop's routes (`docs/codeharden-verification-learning.md`, "Routes"): a person's
 * actions on lessons and proposals change what reaches prompts or file work, so another device is
 * refused (403 `this_computer_only`) and nothing is recorded or filed.
 */

const HERE = "127.0.0.1";
const PHONE = "192.168.1.20";

let base: string;
let server: RunningServer;
let app: Hono;
let projectId: string;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "verification-learning-routes-"));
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
  const project = await server.services.projects.create({
    source: { type: "local", path: mkdtempSync(join(base, "project-")) },
  });
  projectId = project.project.id;
  const db = verificationOf(server.services).db;
  const at = new Date().toISOString();
  const run = vStarted({ projectId, startedAt: at });
  db.append({ projectId, at, kind: "run.started", payload: run });
  db.append({
    projectId,
    at,
    kind: "lesson.recorded",
    payload: vLesson({ projectId, runId: run.id, createdAt: at, lastSeenAt: at }),
  });
  const proposal: VerificationProposal = {
    id: "prop-1",
    projectId,
    kind: "code_check",
    cause: "lint",
    area: null,
    key: "code_check:lint:*",
    title: "Add a check: lint",
    text: "Written by code.",
    count: 3,
    lostMs: null,
    fixKind: null,
    lessonId: null,
    figures: null,
    example: null,
    state: "open",
    issue: null,
    pr: null,
    decisions: [],
    dismissedReason: null,
    importedFrom: null,
    createdAt: at,
    changedAt: at,
  };
  db.append({ projectId, at, kind: "proposal.recorded", payload: proposal });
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

const changes = () =>
  verificationOf(server.services).db.records({
    kinds: ["lesson.changed", "lesson.recorded", "proposal.changed"],
  }).length;

describe("learning routes", () => {
  it("refuse every lesson and proposal action from another device, recording nothing", async () => {
    const before = changes();
    for (const [path, body] of [
      [`/projects/${projectId}/lessons/lesson-1/retire`, {}],
      [`/projects/${projectId}/lessons/lesson-1/restore`, {}],
      [`/projects/${projectId}/lessons/f1/forget`, {}],
      [`/projects/${projectId}/proposals/prop-1/file`, {}],
      [`/projects/${projectId}/proposals/prop-1/dismiss`, { reason: "Not ours." }],
    ] as const) {
      const phone = await call("POST", path, body, PHONE);
      expect(phone.status, path).toBe(403);
      expect(phone.body, path).toMatchObject({ error: { code: "this_computer_only" } });
    }
    expect(changes()).toBe(before);
    const view = VerificationLearningView.parse(
      (await call("GET", `/projects/${projectId}/learning`, undefined, PHONE)).body,
    );
    expect(view.lessons[0]?.lesson.state).toBe("listed");
    expect(view.proposals[0]?.state).toBe("open");
  });

  it("act on this computer, and refuse an unknown action", async () => {
    const retired = await call("POST", `/projects/${projectId}/lessons/lesson-1/retire`, {});
    expect(retired.status).toBe(200);
    expect(VerificationLearningView.parse(retired.body).lessons[0]?.lesson.state).toBe("retired");
    const dismissed = await call("POST", `/projects/${projectId}/proposals/prop-1/dismiss`, {
      reason: "Covered already.",
    });
    expect(dismissed.status).toBe(200);
    expect(VerificationLearningView.parse(dismissed.body).proposals[0]?.state).toBe("dismissed");
    expect((await call("POST", `/projects/${projectId}/lessons/lesson-1/promote`, {})).status).toBe(
      400,
    );
  });
});
