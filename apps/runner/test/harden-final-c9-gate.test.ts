import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GATE_COOKIE, TokenGate } from "../src/harden/gate";

/**
 * The final review of cloud sandboxes, C9 items in the runner's token gate: the open redirect
 * through a path that normalises to `//host` (minor 9), the `Origin` check (minor 10), the dev
 * server unable to set the gate's cookie (minor 11), connection caps and slow clients (minor 13),
 * and the gate's record of use (I-D). Real loopback sockets; small limits so nothing waits long.
 */

const OWN = "https://sb-test.vercel.run";
const ELSEWHERE = "https://evil.example";

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function token() {
  const value = randomBytes(32).toString("base64url");
  return { value, digest: createHash("sha256").update(value).digest("hex") };
}

let up: Server;
let upPort: number;
let seen: { method: string; url: string; cookie: string | undefined }[];
let gate: TokenGate;
let secret: ReturnType<typeof token>;
let clock: number;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

function send(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: gate.port, path, method, headers, agent: false },
      (res) => {
        let body = "";
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Raw bytes to the gate; what came back until it closed or `waitMs` passed. */
function raw(text: string, waitMs = 300): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(gate.port, "127.0.0.1");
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

async function signIn(): Promise<string> {
  const answer = await send(`/?t=${secret.value}`);
  return (answer.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
}

async function openGate(extra: Partial<Parameters<typeof TokenGate.open>[0]> = {}) {
  gate = await TokenGate.open({
    target: upPort,
    digest: secret.digest,
    listen: "loopback",
    origin: OWN,
    now: () => clock,
    ...extra,
  });
}

beforeEach(async () => {
  seen = [];
  clock = 1_000_000;
  up = createServer((req, res) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", cookie: req.headers.cookie });
    res.writeHead(200, {
      "content-type": "text/plain",
      "set-cookie": [
        `${GATE_COOKIE}=forged; Path=/`,
        "theme=dark; Path=/",
        "__host-CODEHARDEN-gate=x",
      ],
    });
    res.end("preview");
  });
  up.on("upgrade", (_req, socket, head: Buffer) => {
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: ${GATE_COOKIE}=forged\r\nSet-Cookie: theme=ws\r\n\r\n`,
    );
    // An echo: the bytes after the handshake come back.
    if (head.length > 0) socket.write(head);
    socket.on("data", (d) => socket.write(d));
  });
  upPort = await listen(up);
  secret = token();
});
afterEach(async () => {
  await gate?.close();
  up.close();
});

describe("the gate's paths (minor 9)", () => {
  beforeEach(() => openGate());

  it("refuses a path that normalises to another host, for the redirect and for forwarding", async () => {
    const cookie = await signIn();
    for (const path of [
      "/.//evil.example/x?t=junk",
      "/./%2E//evil.example/x",
      "/a/..//evil.example",
    ]) {
      const answer = await send(path, { cookie });
      expect(answer.status, path).toBe(400);
      expect(answer.headers.location).toBeUndefined();
    }
    const plain = await send("/.//evil.example/x", { cookie });
    expect(plain.status).toBe(400);
    expect(seen).toHaveLength(0);
  });
});

describe("the gate's Origin check (minor 10)", () => {
  it("trades no token until it knows its own origin", async () => {
    await openGate({ origin: null });
    expect((await send(`/?t=${secret.value}`)).status).toBe(403);
    gate.setOrigin(OWN);
    expect((await send(`/?t=${secret.value}`)).status).toBe(303);
  });

  it("refuses another site's Origin on the token exchange, without using the token up", async () => {
    await openGate();
    expect((await send(`/?t=${secret.value}`, { origin: ELSEWHERE })).status).toBe(403);
    expect((await send(`/?t=${secret.value}`, { origin: "null" })).status).toBe(403);
    expect((await send(`/?t=${secret.value}`, { origin: OWN })).status).toBe(303);
  });

  it("refuses another site's Origin on unsafe methods and upgrades; GET passes", async () => {
    await openGate();
    const cookie = await signIn();
    expect((await send("/save", { cookie, origin: ELSEWHERE }, "POST")).status).toBe(403);
    expect((await send("/save", { cookie, origin: "null" }, "DELETE")).status).toBe(403);
    expect((await send("/save", { cookie, origin: OWN }, "POST")).status).toBe(200);
    expect((await send("/save", { cookie }, "POST")).status).toBe(200);
    expect((await send("/page", { cookie, origin: ELSEWHERE })).status).toBe(200);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "POST /save",
      "POST /save",
      "GET /page",
    ]);
    const upgrade = (origin: string) =>
      `GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\nCookie: ${cookie}\r\n\r\n`;
    expect(await raw(upgrade(ELSEWHERE))).toMatch(/^HTTP\/1\.1 403/);
    expect(await raw(upgrade(OWN))).toMatch(/^HTTP\/1\.1 101/);
  });
});

describe("the gate's cookie is its own (minor 11)", () => {
  beforeEach(() => openGate());

  it("drops a Set-Cookie of its cookie from the dev server, and its cookie from requests", async () => {
    const cookie = await signIn();
    const answer = await send("/", { cookie: `a=1; ${cookie}` });
    expect(answer.status).toBe(200);
    expect(answer.headers["set-cookie"]).toEqual(["theme=dark; Path=/"]);
    expect(seen[0]?.cookie).toBe("a=1");

    const ws = await raw(
      `GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\nping`,
    );
    expect(ws).toMatch(/^HTTP\/1\.1 101/);
    expect(ws).toContain("Set-Cookie: theme=ws");
    expect(ws).not.toContain(`${GATE_COOKIE}=forged`);
    expect(ws).toContain("ping");
  });
});

describe("the gate's record of use (I-D)", () => {
  beforeEach(() => openGate());

  it("says nothing until a request passed, then how long ago the last one did", async () => {
    expect(gate.idleMs()).toBeNull();
    const cookie = await signIn();
    // The token exchange alone and a refused request aren't use.
    await send("/");
    expect(gate.idleMs()).toBeNull();
    await send("/", { cookie });
    expect(gate.idleMs()).toBe(0);
    clock += 45_000;
    expect(gate.idleMs()).toBe(45_000);
  });
});

describe("the gate's connections (minor 13)", () => {
  const sockets: Socket[] = [];
  afterEach(() => {
    for (const s of sockets.splice(0)) s.destroy();
  });

  function hold(): Promise<Socket> {
    return new Promise((resolve) => {
      const socket = connect(gate.port, "127.0.0.1");
      sockets.push(socket);
      socket.on("error", () => undefined);
      socket.on("connect", () => resolve(socket));
    });
  }

  function closed(socket: Socket): Promise<boolean> {
    return new Promise((resolve) => {
      if (socket.destroyed) return resolve(true);
      const timer = setTimeout(() => resolve(false), 400);
      socket.once("close", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  it("caps one client's connections, and the others keep working", async () => {
    await openGate({ limits: { perClient: 3, total: 10 } });
    const cookie = await signIn();
    const held = [await hold(), await hold()];
    await new Promise((r) => setTimeout(r, 30));
    expect(gate.openConnections).toBe(2);
    const third = await hold();
    const fourth = await hold();
    expect(await closed(fourth)).toBe(true);
    expect(await closed(third)).toBe(false);
    for (const s of [...held, third]) s.destroy();
    await new Promise((r) => setTimeout(r, 30));
    expect((await send("/", { cookie })).status).toBe(200);
  });

  it("caps connections in all", async () => {
    await openGate({ limits: { perClient: 10, total: 2 } });
    const a = await hold();
    const b = await hold();
    const c = await hold();
    expect(await closed(c)).toBe(true);
    expect(await closed(a)).toBe(false);
    expect(await closed(b)).toBe(false);
  });

  it("drops a client that sends its headers too slowly, or nothing at all", async () => {
    await openGate({ limits: { headersTimeoutMs: 150, checkEveryMs: 50, idleMs: 5_000 } });
    const slow = await hold();
    slow.write("GET / HTTP/1.1\r\nHost: x\r\n");
    const drip = setInterval(() => slow.writable && slow.write("X-A: b\r\n"), 40);
    const dropped = await closed(slow);
    clearInterval(drip);
    expect(dropped).toBe(true);

    await gate.close();
    await openGate({ limits: { idleMs: 150 } });
    const quiet = await hold();
    expect(await closed(quiet)).toBe(true);
    const cookie = await signIn();
    expect((await send("/", { cookie })).status).toBe(200);
  });
});
