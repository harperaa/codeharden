import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARDEN_PROD_PREVIEW_COPY_AVAILABLE, StartSessionRequest } from "@codeden/contracts";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import {
  baseRepositoryFor,
  ConfirmedRepositories,
  firstGithubRecord,
} from "../src/harden/prod-preview/base-repository";
import { hardenPreviewHolds, PREVIEW_PROJECTS_FILE } from "../src/harden/prod-preview/instance";
import { hardenProdPreviewRoutes, prodPreviewOf } from "../src/harden/prod-preview/routes";
import { PROD_PREVIEW_SETTINGS_FILE } from "../src/harden/prod-preview/settings";
import { errorResponse } from "../src/routes/validate";
import { MemorySecretStore } from "../src/services/secrets";
import { removeTree } from "./support/remove-tree";

/**
 * The switch inside a prod preview (`docs/codeharden-prod-preview.md`, "How it stays apart"):
 * each project's automatic work from GitHub, set on this computer only and only in a preview.
 */

const HERE = "127.0.0.1";
const PHONE = "192.168.1.20";

let base: string;
let server: RunningServer;
let app: Hono;
let projectId: string;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "prod-preview-routes-"));
  const home = mkdtempSync(join(base, "home-"));
  const work = mkdtempSync(join(base, "project-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: work });
  writeFileSync(join(work, "README.md"), "# widgets\n");
  execFileSync("git", ["add", "-A"], { cwd: work });
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "first"],
    { cwd: work },
  );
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
  const created = await server.services.projects.create({ source: { type: "local", path: work } });
  projectId = created.project.id;
  app = new Hono()
    .onError((e, c) => errorResponse(e, c))
    .route("/", hardenProdPreviewRoutes(server.services));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await server.close();
  await removeTree(base);
});

async function call(method: string, path: string, body?: unknown, peer = HERE) {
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
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function becomePreview(): string {
  const previewHome = mkdtempSync(join(base, "preview-"));
  vi.stubEnv("CODEDEN_HARDEN_PREVIEW_ID", "0123456789ab");
  vi.stubEnv("CODEDEN_HARDEN_PREVIEW_HOME", previewHome);
  return previewHome;
}

describe("the copy of your setup and the credentials option, as the app ships", () => {
  it("are refused through the routes, before any dialog, whatever the request says", async () => {
    const confirm = vi.fn(async () => true);
    prodPreviewOf(server.services, { confirm });
    const on = await call("PUT", "/settings", { credentialsOption: true });
    expect(on.status).toBe(409);
    expect(on.body).toMatchObject({ error: { code: "prod_preview_copy_unavailable" } });
    expect((await call("GET", "/settings")).body).toEqual({ credentialsOption: false });
    const start = {
      confirm: true,
      homeMode: "copy",
      credentials: true,
      acknowledgeProtected: true,
      head: "a".repeat(40),
      baseCommit: null,
    };
    for (const body of [start, { ...start, credentials: false }, { ...start, homeMode: "empty" }]) {
      const started = await call("POST", "/sessions/s-none/start", body);
      expect(started.status, JSON.stringify(body)).toBe(409);
      expect(started.body).toMatchObject({ error: { code: "prod_preview_copy_unavailable" } });
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(HARDEN_PROD_PREVIEW_COPY_AVAILABLE).toBe(false);
  });
});

describe("the credentials option, when a copy is available (test seam)", () => {
  it("is switched on only when the person allows it on the screen, whoever sends the request", async () => {
    let answer = false;
    const confirm = vi.fn(async () => answer);
    prodPreviewOf(server.services, { confirm, copyAvailable: true });
    // A request with the app's token is all a script needs; the dialog's answer is what counts.
    const refused = await call("PUT", "/settings", { credentialsOption: true });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: { code: "prod_preview_not_confirmed" } });
    expect((await call("GET", "/settings")).body).toEqual({ credentialsOption: false });
    expect(existsSync(join(server.services.paths.home, PROD_PREVIEW_SETTINGS_FILE))).toBe(false);

    expect((await call("PUT", "/settings", { credentialsOption: true }, PHONE)).status).toBe(403);
    expect(confirm).toHaveBeenCalledTimes(1);

    answer = true;
    const allowed = await call("PUT", "/settings", { credentialsOption: true });
    expect(allowed.body).toEqual({ credentialsOption: true });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect((await call("PUT", "/settings", { credentialsOption: false })).status).toBe(200);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});

describe("the preview's own projects", () => {
  it("are nothing to set in an ordinary app", async () => {
    expect((await call("GET", "/instance")).body).toEqual({
      preview: false,
      projects: [],
      remote: false,
    });
    const set = await call("PUT", `/instance/projects/${projectId}`, { automatic: true });
    expect(set.status).toBe(409);
    expect(set.body).toMatchObject({ error: { code: "not_a_preview" } });
  });

  it("are listed off, turned on only from this computer, and only for a project it has", async () => {
    const previewHome = becomePreview();
    const listed = await call("GET", "/instance");
    expect(listed.body).toMatchObject({
      preview: true,
      projects: [{ projectId, automatic: false }],
    });

    const phone = await call("PUT", `/instance/projects/${projectId}`, { automatic: true }, PHONE);
    expect(phone.status).toBe(403);
    expect(phone.body).toMatchObject({ error: { code: "this_computer_only" } });
    expect(existsSync(join(previewHome, PREVIEW_PROJECTS_FILE))).toBe(false);

    const unknown = await call("PUT", "/instance/projects/nope", { automatic: true });
    expect(unknown.status).toBe(404);
    expect(existsSync(join(previewHome, PREVIEW_PROJECTS_FILE))).toBe(false);

    const bad = await call("PUT", `/instance/projects/${projectId}`, { automatic: "yes" });
    expect(bad.status).toBe(400);
    expect(hardenPreviewHolds(projectId)).toBe(true);

    const on = await call("PUT", `/instance/projects/${projectId}`, { automatic: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ projects: [{ projectId, automatic: true }] });
    expect(hardenPreviewHolds(projectId)).toBe(false);
  });
});

describe("inside a preview, the orchestrator and the sessions it starts", () => {
  const agent = { caller: "mcp" as const, sessionId: null };
  const person = { caller: "ui" as const, sessionId: null };

  it("doesn't let an orchestrator turn no person led start a held project's manager", async () => {
    becomePreview();
    const orchestration = server.services.orchestration;
    await expect(orchestration.messagePm(projectId, "go", agent)).rejects.toMatchObject({
      code: "prod_preview_held",
    });
    await expect(orchestration.askPm(projectId, "why?", { origin: agent })).rejects.toMatchObject({
      code: "prod_preview_held",
    });
    // A person's own request passes the hold; the session it needs then meets the provider check.
    await expect(orchestration.messagePm(projectId, "go", person)).rejects.toMatchObject({
      code: "prod_preview_provider",
    });
  });

  it("starts no session on a provider it can't tell puts every call to the approval check", async () => {
    becomePreview();
    await expect(
      server.services.sessions.start(StartSessionRequest.parse({ projectId, purpose: "work" })),
    ).rejects.toMatchObject({ code: "prod_preview_provider" });
  });
});

describe("the repository a project's base is read from", () => {
  it("stays the first one recorded when origin moves and the app checks the project again", async () => {
    const work = mkdtempSync(join(base, "gh-"));
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: work });
    writeFileSync(join(work, "README.md"), "# app\n");
    execFileSync("git", ["add", "-A"], { cwd: work });
    execFileSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first"],
      { cwd: work },
    );
    execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/first.git"], {
      cwd: work,
    });
    const { project } = await server.services.projects.create({
      source: { type: "local", path: work },
    });
    expect(project.kind).toBe("github");
    // A session points origin at another repository; the app's next start checks the project.
    execFileSync("git", ["remote", "set-url", "origin", "https://github.com/acme/other.git"], {
      cwd: work,
    });
    await server.services.redetector.refresh(project.id);
    const now = server.services.projects.get(project.id);
    expect(now.kind === "github" && now.github.repo).toBe("other");
    // A session made after that still can't count from the other repository.
    const first = firstGithubRecord(server.services.db, project.id);
    expect(first?.kind === "github" && first.github.repo).toBe("first");
    const repositories = new ConfirmedRepositories(server.services.paths.home);
    const unconfirmed = baseRepositoryFor(now, first, repositories.confirmed(project.id));
    expect(unconfirmed).toMatchObject({
      recorded: null,
      repositoryChanged: true,
      shown: "acme/other",
    });
    // Until a person confirms it, on this computer only.
    const phone = await call(
      "POST",
      `/projects/${project.id}/confirm-repository`,
      undefined,
      PHONE,
    );
    expect(phone.status).toBe(403);
    repositories.confirm(project.id, "acme/other");
    const confirmed = baseRepositoryFor(now, first, repositories.confirmed(project.id));
    expect(confirmed.recorded?.repository).toBe("acme/other");
    expect(confirmed.repositoryChanged).toBe(false);
  });
});
