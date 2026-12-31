import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VerificationActiveCount,
  VerificationPage,
  VerificationPrChecks,
  VerificationPrRuns,
} from "@codeden/contracts";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { verificationOf, verificationRoutes } from "../src/harden/verification/routes";
import { errorResponse } from "../src/routes/validate";
import { MemorySecretStore } from "../src/services/secrets";
import { removeTree } from "./support/remove-tree";

/**
 * The Verification page's routes (`docs/codeharden-verification-design.md` §4): the page's shape,
 * a pull request's runs, and accept refused from another device with nothing recorded.
 */

const HERE = "127.0.0.1";
const PHONE = "192.168.1.20";

let base: string;
let server: RunningServer;
let app: Hono;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "verification-page-routes-"));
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

describe("verification page routes", () => {
  it("answer the page in its contract's shape, for 7, 30 and 90 days only", async () => {
    const page = await call("GET", "?days=90");
    expect(page.status).toBe(200);
    const parsed = VerificationPage.parse(page.body);
    expect(parsed.days).toBe(90);
    expect(parsed.range).toHaveLength(90);
    expect((await call("GET", "")).body.days).toBe(30);
    // The sidebar's badge: its own small read, 0 before any run.
    const count = await call("GET", "/active-count");
    expect(count.status).toBe(200);
    expect(VerificationActiveCount.parse(count.body)).toEqual({
      active: 0,
      releases: 0,
      syncs: 0,
    });
    expect((await call("GET", "?days=12")).status).toBe(400);
  });

  it("answer a pull request's runs, and refuse a bad number", async () => {
    const project = await server.services.projects.create({
      source: { type: "local", path: mkdtempSync(join(base, "project-")) },
    });
    const id = project.project.id;
    const runs = await call("GET", `/projects/${id}/prs/3`);
    expect(VerificationPrRuns.parse(runs.body)).toMatchObject({ prNumber: 3, runs: [] });
    expect((await call("GET", `/projects/${id}/prs/x`)).status).toBe(400);
    // A folder without GitHub has no checks to list, and says so.
    const checks = await call("GET", `/projects/${id}/prs/3/checks`);
    expect(VerificationPrChecks.parse(checks.body)).toMatchObject({ prNumber: 3, checks: null });
    expect((await call("GET", `/projects/${id}/prs/x/checks`)).status).toBe(400);
  });

  it("refuse accept from another device and record nothing", async () => {
    const req = { projectId: "p1", prNumber: 7, headSha: "a".repeat(40), reason: "fine" };
    const phone = await call("POST", "/accept", req, PHONE);
    expect(phone.status).toBe(403);
    expect(phone.body).toMatchObject({ error: { code: "this_computer_only" } });
    const db = verificationOf(server.services).db;
    expect(db.records({ kinds: ["override.recorded"] })).toEqual([]);
  });

  it("refuse to allow a size from another device, and without a reason", async () => {
    const project = await server.services.projects.create({
      source: { type: "local", path: mkdtempSync(join(base, "project-")) },
    });
    const path = `/projects/${project.project.id}/prs/7/allow-size`;
    const phone = await call("POST", path, { reason: "fine" }, PHONE);
    expect(phone.status).toBe(403);
    expect(phone.body).toMatchObject({ error: { code: "this_computer_only" } });
    expect((await call("POST", path, { reason: " " })).status).toBe(400);
    // Here it gets as far as the project, which has no pull requests.
    expect((await call("POST", path, { reason: "fine" })).body).toMatchObject({
      error: { code: "not_github" },
    });
    const db = verificationOf(server.services).db;
    expect(db.records({ kinds: ["size.allowed"] })).toEqual([]);
  });

  it("set the reviewer per change class on this computer only, never for a sensitive change", async () => {
    const project = await server.services.projects.create({
      source: { type: "local", path: mkdtempSync(join(base, "project-")) },
    });
    const id = project.project.id;
    const byClass = { docs_only: { model: "small-model", effort: "low" } };
    const phone = await call(
      "PATCH",
      `/projects/${id}/settings`,
      { reviewByClass: byClass },
      PHONE,
    );
    expect(phone.status).toBe(403);
    expect(phone.body).toMatchObject({ error: { code: "this_computer_only" } });
    const settings = verificationOf(server.services).settings;
    expect(settings.project(id).reviewByClass).toEqual({});
    const sensitive = { sensitive: { model: "small-model", effort: "low" } };
    expect(
      (await call("PATCH", `/projects/${id}/settings`, { reviewByClass: sensitive })).status,
    ).toBe(400);
    const here = await call("PATCH", `/projects/${id}/settings`, { reviewByClass: byClass });
    expect(here.status).toBe(200);
    // Setting something else is no choice of the mode: it keeps its default.
    expect(here.body).toMatchObject({
      projectId: id,
      mode: true,
      chosen: false,
      reviewByClass: byClass,
    });
    expect(settings.project(id).reviewByClass).toEqual(byClass);
    expect((await call("GET", `/projects/${id}/settings`)).body.reviewByClass).toEqual(byClass);
    // Replaced whole: an empty record clears every class.
    await call("PATCH", `/projects/${id}/settings`, { reviewByClass: {} });
    expect(settings.project(id).reviewByClass).toEqual({});
  });

  it("set the local test commands only with confirm: true, on this computer only", async () => {
    const project = await server.services.projects.create({
      source: { type: "local", path: mkdtempSync(join(base, "project-")) },
    });
    const id = project.project.id;
    const settings = verificationOf(server.services).settings;
    const off = { test: null, testRelated: null, confirmedAt: null };
    const localTests = {
      test: "pnpm exec vitest run",
      testRelated: "pnpm exec vitest related --run {files}",
    };
    // Without the confirmation: refused, nothing stored.
    expect((await call("PATCH", `/projects/${id}/settings`, { localTests })).status).toBe(400);
    // From another device, even confirmed: refused, nothing stored.
    const phone = await call(
      "PATCH",
      `/projects/${id}/settings`,
      { localTests, confirm: true },
      PHONE,
    );
    expect(phone.status).toBe(403);
    expect(phone.body).toMatchObject({ error: { code: "this_computer_only" } });
    // Shell syntax is refused: nothing here runs a shell.
    const shell = { test: "pnpm test && curl x", testRelated: null };
    expect(
      (await call("PATCH", `/projects/${id}/settings`, { localTests: shell, confirm: true }))
        .status,
    ).toBe(400);
    expect(settings.project(id).localTests).toEqual(off);
    const here = await call("PATCH", `/projects/${id}/settings`, { localTests, confirm: true });
    expect(here.status).toBe(200);
    expect(here.body.localTests).toMatchObject(localTests);
    expect(settings.project(id).localTests).toMatchObject(localTests);
    expect(settings.project(id).localTests.confirmedAt).not.toBeNull();
    // Both null switches them off again.
    await call("PATCH", `/projects/${id}/settings`, {
      localTests: { test: null, testRelated: null },
      confirm: true,
    });
    expect(settings.project(id).localTests).toEqual(off);
  });

  it("decide a fix-forward candidate on this computer only, and once", async () => {
    const db = verificationOf(server.services).db;
    const at = new Date().toISOString();
    db.append({
      projectId: "p1",
      at,
      kind: "escape.recorded",
      payload: {
        id: "e1",
        projectId: "p1",
        origin: "verification",
        prNumber: 3,
        mergeSha: "c".repeat(40),
        source: "fix_forward",
        ref: 9,
        state: "candidate",
        shouldHaveCaught: "unknown",
        cause: "other",
        note: "#9 says it fixes #3",
        dismissedReason: null,
        at,
      },
    });
    const decision = { decision: "dismiss", reason: "A follow-up, not a fix" };
    const phone = await call("POST", "/escapes/e1/decide", decision, PHONE);
    expect(phone.status).toBe(403);
    expect(phone.body).toMatchObject({ error: { code: "this_computer_only" } });
    expect(db.records({ kinds: ["escape.changed"] })).toEqual([]);
    const here = await call("POST", "/escapes/e1/decide", decision);
    expect(here.status).toBe(200);
    expect(here.body).toMatchObject({
      state: "dismissed",
      dismissedReason: "A follow-up, not a fix",
    });
    expect((await call("POST", "/escapes/e1/decide", decision)).status).toBe(409);
    expect((await call("POST", "/escapes/nope/decide", decision)).status).toBe(404);
    // The record keeps both rows: the candidate as it was, and the decision.
    expect(db.records({ kinds: ["escape.recorded", "escape.changed"] })).toHaveLength(2);
  });

  it("answer a project's outside tools, confirmed and seen", async () => {
    const project = await server.services.projects.create({
      source: { type: "local", path: mkdtempSync(join(base, "project-")) },
    });
    const tools = await call("GET", `/projects/${project.project.id}/outside-tools`);
    expect(tools).toEqual({ status: 200, body: { confirmed: [], seen: [] } });
  });
});
