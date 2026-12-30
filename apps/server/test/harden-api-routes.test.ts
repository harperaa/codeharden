import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscriptSearchResponse } from "@codeden/contracts";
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
  it("reads and writes provider config files through the guard", async () => {
    const put = await call("PUT", "/files", { root: "claude", path: "CLAUDE.md", content: "# Me" });
    expect(put.json()).toMatchObject({ exists: true, content: "# Me" });
    const read = await call("GET", "/files?root=claude&path=CLAUDE.md");
    expect(read.json()).toMatchObject({ content: "# Me" });
    expect((await call("GET", "/files?root=claude&path=../escape.txt")).status).toBe(403);
    expect((await call("GET", "/files?root=claude&path=.credentials.json")).status).toBe(403);
  });

  it("searches transcripts behind the install token and validates the query", async () => {
    const path = `/search/transcripts?q=${encodeURIComponent('"prisma migrate" OR NEAR(')}`;
    expect((await fetch(`${server.url}/api${path}`)).status).toBe(401);
    const res = await call("GET", path);
    expect(res.status).toBe(200);
    expect(TranscriptSearchResponse.parse(res.json())).toEqual({
      query: '"prisma migrate" OR NEAR(',
      hits: [],
      nextCursor: null,
    });
    const filtered = await call(
      "GET",
      "/search/transcripts?q=cart%00hook&role=pm&includeArchived=false&cursor=12&limit=5",
    );
    expect(filtered.status).toBe(200);
    expect(TranscriptSearchResponse.parse(filtered.json())).toMatchObject({ query: "cart hook" });
    expect((await call("GET", "/search/transcripts?q=")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&limit=500")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&cursor=next")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&role=boss")).status).toBe(400);
  });
});
