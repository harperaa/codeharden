import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretsStatus } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import type { Exec } from "../src/services/exec";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);
let home: string;
let server: RunningServer;

const fakeExec: Exec = async (command, args) => {
  const key = [command, ...args].join(" ");
  const ok = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: command,
  });
  if (key === "codex --version") return ok("codex-cli 0.160.1");
  if (key === "codex login status") return ok("Logged in using ChatGPT");
  return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-routes-"));
  mkdirSync(join(home, "user", "work", "app"), { recursive: true });
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    exec: fakeExec,
    userHome: join(home, "user"),
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: () => JSON.parse(text) as unknown,
  };
};

describe("api routes", () => {
  it("validates bodies and maps service errors", async () => {
    const bad = await call("POST", "/sessions", { projectId: 5 });
    expect(bad.status).toBe(400);
    expect(bad.json()).toMatchObject({ error: { code: "bad_request" } });
    const missing = await call("POST", "/sessions", { projectId: "nope", input: { text: "x" } });
    expect(missing.status).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "project_not_found" } });
    expect((await call("GET", "/sessions/nope")).status).toBe(404);
  });

  it("serves artifacts with safe headers", async () => {
    const artifact = server.services.artifacts.save({
      bytes: Buffer.from("<svg onload=alert(1)>"),
      name: 'evil".svg',
      mediaType: "image/svg+xml",
      kind: "file",
    });
    const res = await call("GET", `/artifacts/${artifact.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.text).toBe("<svg onload=alert(1)>");
    expect((await call("GET", "/artifacts/missing")).status).toBe(404);
  });

  it("stores secrets without ever returning them", async () => {
    expect((await call("PUT", "/secrets/elevenlabs.apiKey", { value: "sk-secret" })).status).toBe(
      200,
    );
    const status = await call("GET", "/secrets");
    expect(status.text).not.toContain("sk-secret");
    const parsed = SecretsStatus.parse(status.json());
    expect(parsed.backend).toBe("memory");
    expect(parsed.keys.find((k) => k.key === "elevenlabs.apiKey")?.set).toBe(true);
    expect((await call("PUT", "/secrets/aws.secretKey", { value: "x" })).status).toBe(400);
    await call("DELETE", "/secrets/elevenlabs.apiKey");
    expect(
      SecretsStatus.parse((await call("GET", "/secrets")).json()).keys.every((k) => !k.set),
    ).toBe(true);
  });
});
