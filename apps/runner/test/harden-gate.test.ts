import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request,
  type Server,
} from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HARDEN_PLACEHOLDER,
  HARDEN_PUBLIC_LINK_TOKEN,
  type HardenGateOpened,
  type HardenPreviewRunState,
  RunnerCommand,
} from "@codeden/contracts";
import type { PreviewExit, PreviewProcess, SpawnSpec } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunnerCore } from "../src/commands";
import { GATE_COOKIE, GATE_MAX_BODY_BYTES, TokenGate } from "../src/harden/gate";
import {
  closeHardenPreviews,
  executeHardenPreview,
  hardenPreviewSeam,
} from "../src/harden/preview";

const compared = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return {
    ...real,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      compared.count++;
      return real.timingSafeEqual(a, b);
    },
  };
});

/**
 * Cloud sandboxes phase C9: the runner's token gate in front of a public preview link. Real
 * loopback sockets (an upstream that records what reaches it); nothing leaves this machine.
 */

interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

function token(): { value: string; digest: string } {
  const value = randomBytes(32).toString("base64url");
  return { value, digest: createHash("sha256").update(value).digest("hex") };
}

/** A dev server stand-in on a free loopback port that records every request and upgrade. */
async function upstream(): Promise<{ server: Server; port: number; seen: Seen[]; ws: Seen[] }> {
  const seen: Seen[] = [];
  const ws: Seen[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      res.writeHead(200, {
        "content-type": "text/plain",
        connection: "keep-alive, x-private-hop",
        "x-private-hop": "dropped",
      });
      res.end("hello from the preview");
    });
  });
  server.on("upgrade", (req: IncomingMessage, socket, head: Buffer) => {
    ws.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: "" });
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
    // An echo: the bytes after the handshake come back.
    if (head.length > 0) socket.write(head);
    socket.on("data", (d) => socket.write(d));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return { server, port: typeof address === "object" && address ? address.port : 0, seen, ws };
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function get(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
  body?: string,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
      let text = "";
      res.on("data", (c) => {
        text += c;
      });
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
      );
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Raw bytes to the gate, and everything it answered until it closed or went quiet. */
function raw(port: number, text: string, waitMs = 300): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    let got = "";
    const done = () => {
      socket.destroy();
      resolve(got);
    };
    socket.on("data", (d) => {
      got += d.toString("latin1");
    });
    socket.on("end", done);
    socket.on("error", done);
    socket.on("connect", () => socket.write(text));
    setTimeout(done, waitMs);
  });
}

function cookieOf(answer: Answer): string {
  const set = answer.headers["set-cookie"]?.[0] ?? "";
  return set.split(";")[0] ?? "";
}

let up: Awaited<ReturnType<typeof upstream>>;
let other: Awaited<ReturnType<typeof upstream>>;
let gate: TokenGate;
let secret: ReturnType<typeof token>;

async function signIn(): Promise<string> {
  const answer = await get(gate.port, `/app?x=1&t=${secret.value}`);
  return cookieOf(answer);
}

describe("the token gate", () => {
  beforeEach(async () => {
    up = await upstream();
    other = await upstream();
    secret = token();
    gate = await TokenGate.open({
      target: up.port,
      digest: secret.digest,
      listen: "loopback",
      origin: "https://sb-test.vercel.run",
    });
  });
  afterEach(async () => {
    await gate.close();
    up.server.close();
    other.server.close();
  });

  it("a token is 256 random bits that isn't the proxy placeholder's shape", () => {
    expect(secret.value).toMatch(HARDEN_PUBLIC_LINK_TOKEN);
    expect(secret.value).not.toMatch(HARDEN_PLACEHOLDER);
    expect(Buffer.from(secret.value, "base64url")).toHaveLength(32);
  });

  it("answers 401 without its cookie, saying nothing of what is behind it", async () => {
    const answer = await get(gate.port, "/");
    expect(answer.status).toBe(401);
    expect(answer.body).toBe("Unauthorized");
    expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
    expect(answer.headers["set-cookie"]).toBeUndefined();
    expect(up.seen).toHaveLength(0);
  });

  it("trades the one-time token for an HttpOnly cookie and redirects without it", async () => {
    const answer = await get(gate.port, `/app?x=1&t=${secret.value}`);
    expect(answer.status).toBe(303);
    expect(answer.headers.location).toBe("/app?x=1");
    expect(answer.headers["referrer-policy"]).toBe("no-referrer");
    const set = answer.headers["set-cookie"]?.[0] ?? "";
    expect(set).toMatch(new RegExp(`^${GATE_COOKIE}=[A-Za-z0-9_-]{43}; `));
    for (const part of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax"])
      expect(set).toContain(part);
    expect(set).not.toContain("Domain");
    expect(set).not.toContain(secret.value);
    expect(up.seen).toHaveLength(0);

    const page = await get(gate.port, "/app?x=1", { cookie: cookieOf(answer) });
    expect(page.status).toBe(200);
    expect(page.body).toBe("hello from the preview");
  });

  it("refuses a second use of the same token, and a wrong one, comparing in constant time", async () => {
    const cookie = await signIn();
    expect(cookie).not.toBe("");
    const again = await get(gate.port, `/?t=${secret.value}`);
    expect(again.status).toBe(401);
    expect(again.headers["set-cookie"]).toBeUndefined();

    const before = compared.count;
    const wrong = await get(gate.port, `/?t=${token().value}`);
    expect(wrong.status).toBe(401);
    const forged = await get(gate.port, "/", { cookie: `${GATE_COOKIE}=${token().value}` });
    expect(forged.status).toBe(401);
    // Each check compared fixed-length digests with `timingSafeEqual`.
    expect(compared.count).toBeGreaterThan(before);
    // The browser that is in may open the link again (from its history): it just goes in.
    const reopened = await get(gate.port, `/?t=${secret.value}`, { cookie });
    expect(reopened.status).toBe(303);
    expect(reopened.headers["set-cookie"]).toBeUndefined();
  });

  it("forwards without its cookie, the hop-by-hop headers or the client's routing headers", async () => {
    const cookie = await signIn();
    const answer = await get(gate.port, "/api", {
      cookie: `theme=dark; ${cookie}; sid=42`,
      host: "evil.example:8443",
      "x-forwarded-host": "evil.example",
      forwarded: "for=1.2.3.4",
      connection: "x-secret-hop",
      "x-secret-hop": "nope",
      "proxy-authorization": "Basic Zm9vOmJhcg==",
      "x-app": "kept",
    });
    expect(answer.status).toBe(200);
    expect(answer.headers["x-private-hop"]).toBeUndefined();
    const seen = up.seen[0];
    expect(seen?.headers.host).toBe(`localhost:${up.port}`);
    expect(seen?.headers.cookie).toBe("theme=dark; sid=42");
    expect(seen?.headers["x-app"]).toBe("kept");
    for (const name of ["x-forwarded-host", "forwarded", "x-secret-hop", "proxy-authorization"]) {
      expect(seen?.headers[name]).toBeUndefined();
    }
  });

  it("never reaches another host or port: absolute-form, Host tricks and dot segments", async () => {
    const cookie = await signIn();
    const absolute = await raw(
      gate.port,
      `GET http://127.0.0.1:${other.port}/secret HTTP/1.1\r\nHost: 127.0.0.1:${other.port}\r\nCookie: ${cookie}\r\n\r\n`,
    );
    expect(absolute).toMatch(/^HTTP\/1\.1 400/);
    const doubled = await get(gate.port, `//127.0.0.1:${other.port}/secret`, { cookie });
    expect(doubled.status).toBe(400);
    const host = await get(gate.port, "/x", { cookie, host: `127.0.0.1:${other.port}` });
    expect(host.status).toBe(200);
    const dots = await get(gate.port, "/a/../../b", { cookie });
    expect(dots.status).toBe(200);
    expect(other.seen).toHaveLength(0);
    expect(up.seen.map((s) => s.url)).toEqual(["/x", "/b"]);
  });

  it("caps header and body sizes", async () => {
    const cookie = await signIn();
    const big = await raw(
      gate.port,
      `GET / HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nX-Big: ${"a".repeat(20_000)}\r\n\r\n`,
    );
    expect(big).toMatch(/^HTTP\/1\.1 (431|400)/);
    const declared = await raw(
      gate.port,
      `POST / HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Length: ${GATE_MAX_BODY_BYTES + 1}\r\n\r\n`,
    );
    expect(declared).toMatch(/^HTTP\/1\.1 413/);
    expect(up.seen).toHaveLength(0);
  });

  it("passes WebSocket upgrades with the cookie, and refuses them without", async () => {
    const upgrade = (extra: string) =>
      `GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`;
    const refused = await raw(gate.port, upgrade(""));
    expect(refused).toMatch(/^HTTP\/1\.1 401/);
    expect(up.ws).toHaveLength(0);

    const cookie = await signIn();
    const answer = await raw(gate.port, `${upgrade(`Cookie: ${cookie}; a=b\r\n`)}ping`);
    expect(answer).toMatch(/^HTTP\/1\.1 101/);
    expect(answer).toContain("ping");
    expect(up.ws[0]?.headers.host).toBe(`localhost:${up.port}`);
    expect(up.ws[0]?.headers.cookie).toBe("a=b");
    expect(up.ws[0]?.headers.upgrade).toBe("websocket");
  });

  it("stops working once closed, cookie and all", async () => {
    const cookie = await signIn();
    const port = gate.port;
    await gate.close();
    await expect(get(port, "/", { cookie })).rejects.toThrow();
  });
});

class ScriptedProcess implements PreviewProcess {
  stopped = false;
  readonly started = "2026-11-29T10:00:00.000Z";
  private end!: (exit: PreviewExit) => void;
  readonly exited = new Promise<PreviewExit>((resolve) => {
    this.end = resolve;
  });
  constructor(
    readonly pid: number,
    readonly spec: SpawnSpec,
  ) {}
  async stop(): Promise<void> {
    this.stopped = true;
    this.end({ code: null, signal: "SIGTERM" });
  }
  killNow(): void {
    this.stopped = true;
  }
}

describe("harden.gate.* on a sandbox runner", () => {
  const SESSION = "sess-1";
  const RUN = "b".repeat(32);
  let home: string;
  let core: RunnerCore;

  beforeEach(async () => {
    up = await upstream();
    home = realpathSync(mkdtempSync(join(tmpdir(), "harden-gate-")));
    mkdirSync(join(home, "ws", "clone-1"), { recursive: true });
    hardenPreviewSeam(home, {
      spawn: (spec) => new ScriptedProcess(1, spec),
      isListening: async (port) => port === up.port,
      portIsFree: async () => true,
      stopGraceMs: 0,
      leaseMs: null,
    });
    core = { home, backend: "fake-sandbox" } as RunnerCore;
    await executeHardenPreview(core, {
      name: "harden.preview.start",
      sessionId: SESSION,
      run: RUN,
      cwd: join(home, "ws", "clone-1"),
      command: "run-dev --port {port}",
      prepareCommand: null,
      portVars: ["PORT"],
      portCount: 1,
      portRange: { from: up.port, to: up.port },
      avoid: [],
      urlFrom: "port",
      urlPattern: null,
    });
    const state = (await executeHardenPreview(core, {
      name: "harden.preview.status",
      sessionId: SESSION,
      run: RUN,
      since: 0,
    })) as HardenPreviewRunState;
    expect(state.status).toBe("running");
  });
  afterEach(async () => {
    await closeHardenPreviews(core);
    hardenPreviewSeam(home, null);
    rmSync(home, { recursive: true, force: true });
    up.server.close();
  });

  const open = (over: Record<string, unknown> = {}) =>
    executeHardenPreview(core, {
      name: "harden.gate.open",
      sessionId: SESSION,
      run: RUN,
      port: up.port,
      digest: secret.digest,
      listen: "loopback",
      ...over,
    } as never) as Promise<HardenGateOpened>;

  it("are runner commands, with only a digest of the token", () => {
    secret = token();
    const cmd = {
      name: "harden.gate.open",
      sessionId: SESSION,
      run: RUN,
      port: 4000,
      digest: secret.digest,
      listen: "all",
    };
    expect(RunnerCommand.safeParse(cmd).success).toBe(true);
    expect(RunnerCommand.safeParse({ ...cmd, digest: secret.value }).success).toBe(false);
    expect(RunnerCommand.safeParse({ ...cmd, listen: "0.0.0.0" }).success).toBe(false);
  });

  it("opens only for the run's own port, closes on demand and with the preview's stop", async () => {
    secret = token();
    await expect(open({ port: up.port + 1 })).rejects.toThrow(/own port/);
    await expect(open({ run: "c".repeat(32) })).rejects.toThrow(/isn't running/);
    const opened = await open();
    expect(opened.port).not.toBe(up.port);
    // No token is traded until the server tells the gate its origin.
    expect((await get(opened.port, `/?t=${secret.value}`)).status).toBe(403);
    const origin = `http://127.0.0.1:${opened.port}`;
    expect(
      await executeHardenPreview(core, {
        name: "harden.gate.origin",
        sessionId: SESSION,
        run: RUN,
        origin,
      }),
    ).toEqual({ set: true });
    const answer = await get(opened.port, `/?t=${secret.value}`);
    expect(answer.status).toBe(303);
    const cookie = cookieOf(answer);
    const status = () =>
      executeHardenPreview(core, {
        name: "harden.preview.status",
        sessionId: SESSION,
        run: RUN,
        since: 0,
      }) as Promise<HardenPreviewRunState>;
    // The status says when the gate last passed a request on (the server's idle clock, I-D).
    expect((await status()).gateIdleMs).toBeNull();
    expect((await get(opened.port, "/", { cookie })).status).toBe(200);
    expect((await status()).gateIdleMs).toEqual(expect.any(Number));

    expect(
      await executeHardenPreview(core, { name: "harden.gate.close", sessionId: SESSION }),
    ).toEqual({ closed: true });
    await expect(get(opened.port, "/", { cookie })).rejects.toThrow();

    // A new link: a new gate; the preview's stop takes it with it.
    secret = token();
    const again = await open();
    await executeHardenPreview(core, {
      name: "harden.gate.origin",
      sessionId: SESSION,
      run: RUN,
      origin: `http://127.0.0.1:${again.port}`,
    });
    await executeHardenPreview(core, { name: "harden.preview.stop", sessionId: SESSION, run: RUN });
    await expect(get(again.port, `/?t=${secret.value}`)).rejects.toThrow();
  });

  it("is refused on the app's own computer", async () => {
    secret = token();
    const local = { ...core, backend: "local" } as RunnerCore;
    await expect(
      executeHardenPreview(local, {
        name: "harden.gate.open",
        sessionId: SESSION,
        run: RUN,
        port: up.port,
        digest: secret.digest,
        listen: "loopback",
      }),
    ).rejects.toThrow(/in a sandbox/);
  });
});
