import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GATE_COOKIE, TokenGate } from "../src/harden/gate";
import { requestFraming } from "../src/harden/gate-http";
import { DEFAULT_GATE_LIMITS } from "../src/harden/gate-limits";
import { insideSandbox } from "../src/harden/gate-use";

/**
 * The review of the cloud sandboxes' fixes, the runner's token gate: request smuggling through a
 * `Connection` header that names a framing header (minor 14) and its neighbours, the per-client
 * cap (minor 15), the dev server's `Clear-Site-Data` and folded lines on a 101 (a nit), a slow
 * answer that isn't a quiet connection (a nit), and whose requests count as use. Real loopback
 * sockets, small limits.
 */

const OWN = "https://sb-test.vercel.run";

interface Seen {
  method: string;
  url: string;
  host: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

let up: Server;
let upPort: number;
let seen: Seen[];
let gate: TokenGate;
let secret: { value: string; digest: string };
let clock: number;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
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

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port: gate.port, path, headers, agent: false },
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
    },
  );
}

async function signIn(): Promise<string> {
  const answer = await get(`/?t=${secret.value}`);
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

const SMUGGLED = "GET /smuggled HTTP/1.1\r\nHost: evil.example\r\n\r\n";

beforeEach(async () => {
  seen = [];
  clock = 1_000_000;
  up = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        host: req.headers.host,
        headers: req.headers,
        body,
      });
      const answer = () => {
        res.writeHead(200, {
          "content-type": "text/plain",
          ...(req.url === "/clear" ? { "clear-site-data": '"cookies"' } : {}),
        });
        res.end("preview");
      };
      if (req.url === "/slow") setTimeout(answer, 400);
      else answer();
    });
  });
  up.on("upgrade", (req, socket) => {
    const extra =
      req.url === "/fold"
        ? `Set-Cookie: theme=x\r\n ; ${GATE_COOKIE}=forged\r\n`
        : 'Clear-Site-Data: "cookies"\r\nSet-Cookie: theme=ws\r\n';
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${extra}\r\n`,
    );
  });
  upPort = await listen(up);
  const value = randomBytes(32).toString("base64url");
  secret = { value, digest: createHash("sha256").update(value).digest("hex") };
});
afterEach(async () => {
  await gate?.close();
  up.close();
});

describe("the gate's framing (minor 14)", () => {
  beforeEach(() => openGate());

  it("refuses the probe: a GET with a body and Connection: content-length reaches nothing", async () => {
    const cookie = await signIn();
    const answer = await raw(
      `GET / HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nConnection: content-length\r\nContent-Length: ${SMUGGLED.length}\r\n\r\n${SMUGGLED}`,
    );
    expect(answer).toMatch(/^HTTP\/1\.1 400/);
    expect(seen).toHaveLength(0);
  });

  it("refuses every neighbour of it, and the dev server sees none of them", async () => {
    const cookie = await signIn();
    const head = `POST / HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\n`;
    const body = `0\r\n\r\n${SMUGGLED}`;
    const cases = {
      "CL+TE": `${head}Content-Length: ${body.length}\r\nTransfer-Encoding: chunked\r\n\r\n${body}`,
      "TE+CL": `${head}Transfer-Encoding: chunked\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
      "duplicate CL": `${head}Content-Length: 5\r\nContent-Length: 5\r\n\r\nhello`,
      "comma-joined CL": `${head}Content-Length: 5, 5\r\n\r\nhello`,
      "TE chunked, identity": `${head}Transfer-Encoding: chunked, identity\r\n\r\n${body}`,
      "TE identity": `${head}Transfer-Encoding: identity\r\n\r\n${body}`,
      "Connection: transfer-encoding": `${head}Connection: transfer-encoding\r\nTransfer-Encoding: chunked\r\n\r\n${body}`,
      "Connection: host": `${head}Connection: keep-alive, host\r\nContent-Length: 0\r\n\r\n`,
      "Connection: cookie": `${head}Connection: cookie\r\nContent-Length: 0\r\n\r\n`,
      "Connection: origin": `${head}Connection: origin\r\nContent-Length: 0\r\n\r\n`,
      "folded CL": `${head}Content-Length: 5\r\n 0\r\n\r\nhello`,
      "folded TE": `${head}Transfer-Encoding: chunked\r\n , identity\r\n\r\n${body}`,
    };
    for (const [name, text] of Object.entries(cases)) {
      const answer = await raw(text);
      expect(answer, name).toMatch(/^HTTP\/1\.1 400/);
    }
    expect(seen).toHaveLength(0);
  });

  it("passes a body on with its own framing, one request per connection", async () => {
    const cookie = await signIn();
    const chunked = await raw(
      `GET / HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${SMUGGLED.length.toString(16)}\r\n${SMUGGLED}\r\n0\r\n\r\n`,
    );
    expect(chunked).toMatch(/^HTTP\/1\.1 200/);
    const length = await raw(
      `POST /save HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello`,
    );
    expect(length).toMatch(/^HTTP\/1\.1 200/);
    // The chunked body stayed a body: no second request reached the dev server.
    expect(seen.map((s) => `${s.method} ${s.url} ${s.host}`)).toEqual([
      `GET / localhost:${upPort}`,
      `POST /save localhost:${upPort}`,
    ]);
    expect(seen[0]?.body).toBe(SMUGGLED);
    expect(seen[0]?.headers["transfer-encoding"]).toBe("chunked");
    expect(seen[1]?.body).toBe("hello");
    expect(seen[1]?.headers["content-length"]).toBe("5");
    // Other hop-by-hop headers named in Connection are still taken out, never framing.
    const hop = await get("/", { cookie, connection: "x-secret-hop", "x-secret-hop": "1" });
    expect(hop.status).toBe(200);
    expect(seen[2]?.headers["x-secret-hop"]).toBeUndefined();
  });

  it("refuses an upgrade that carries a body or a framing trick", async () => {
    const cookie = await signIn();
    const upgrade = (extra: string) =>
      `GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n${extra}\r\n`;
    expect(await raw(`${upgrade("Content-Length: 5\r\n")}hello`)).toMatch(/^HTTP\/1\.1 400/);
    expect(await raw(upgrade("Transfer-Encoding: chunked\r\n"))).toMatch(/^HTTP\/1\.1 400/);
    expect(
      await raw(
        `GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade, cookie\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`,
      ),
    ).toMatch(/^HTTP\/1\.1 400/);
  });

  it("reads framing from the raw headers", () => {
    expect(requestFraming(["Host", "x"])).toBeNull();
    expect(requestFraming(["Content-Length", "0"])).toBeNull();
    expect(requestFraming(["Content-Length", "12"])).toEqual({ length: "12" });
    expect(requestFraming(["Transfer-Encoding", "Chunked"])).toBe("chunked");
    expect(requestFraming(["Content-Length", "1", "content-length", "1"])).toBe("refused");
    expect(requestFraming(["Content-Length", "+1"])).toBe("refused");
    expect(requestFraming(["Transfer-Encoding", "gzip, chunked"])).toBe("refused");
    expect(requestFraming(["Connection", "Content-Length"])).toBe("refused");
    expect(requestFraming(["Connection", "upgrade"], true)).toBeNull();
    expect(requestFraming(["Content-Length", "3"], true)).toBe("refused");
  });
});

describe("the dev server's answers (a nit)", () => {
  beforeEach(() => openGate());

  it("drops Clear-Site-Data, on an answer and on a 101", async () => {
    const cookie = await signIn();
    const answer = await get("/clear", { cookie });
    expect(answer.status).toBe(200);
    expect(answer.headers["clear-site-data"]).toBeUndefined();
    const ws = await raw(
      `GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`,
    );
    expect(ws).toMatch(/^HTTP\/1\.1 101/);
    expect(ws).toContain("Set-Cookie: theme=ws");
    expect(ws.toLowerCase()).not.toContain("clear-site-data");
  });

  it("passes no 101 with a folded line, which could carry the gate's cookie", async () => {
    const cookie = await signIn();
    const ws = await raw(
      `GET /fold HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`,
    );
    expect(ws).toBe("");
  });
});

describe("the gate's connections (minor 15 and a nit)", () => {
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

  it("caps one address no lower than everyone: behind the edge, all may share one", async () => {
    expect(DEFAULT_GATE_LIMITS.perClient).toBe(DEFAULT_GATE_LIMITS.total);
    await openGate({ limits: { total: 80 } });
    const cookie = await signIn();
    for (let i = 0; i < 70; i++) await hold();
    await new Promise((r) => setTimeout(r, 50));
    expect(gate.openConnections).toBe(70);
    expect((await get("/", { cookie })).status).toBe(200);
  });

  it("doesn't cut a request whose answer is slow, then times the connection out as before", async () => {
    await openGate({ limits: { idleMs: 150, pendingMs: 5_000 } });
    const cookie = await signIn();
    const answer = await raw(`GET /slow HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\n\r\n`, 1_000);
    // The answer came after 400 ms, past the 150 ms quiet limit; then the idle connection closed.
    expect(answer).toMatch(/^HTTP\/1\.1 200/);
    expect(answer).toContain("preview");
  });
});

describe("whose requests are use", () => {
  it("only a client outside the sandbox: its loopback and own addresses aren't", () => {
    const own = new Set(["10.0.0.5", "fd00::5"]);
    expect(insideSandbox("127.0.0.1", own)).toBe(true);
    expect(insideSandbox("127.8.9.10", own)).toBe(true);
    expect(insideSandbox("::1", own)).toBe(true);
    expect(insideSandbox("::ffff:127.0.0.1", own)).toBe(true);
    expect(insideSandbox("10.0.0.5", own)).toBe(true);
    expect(insideSandbox("::ffff:10.0.0.5", own)).toBe(true);
    expect(insideSandbox("FD00::5", own)).toBe(true);
    expect(insideSandbox(undefined, own)).toBe(true);
    expect(insideSandbox("203.0.113.9", own)).toBe(false);
  });

  it("a request from the sandbox's own loopback passes but isn't use where the gate listens on all", async () => {
    await openGate({ listen: "all", ownAddresses: () => new Set() });
    const cookie = await signIn();
    expect((await get("/", { cookie })).status).toBe(200);
    expect(gate.idleMs()).toBeNull();
    await gate.close();
    // On loopback (the provider's router reaches the sandbox there) it is.
    await openGate();
    const again = await signIn();
    expect((await get("/", { cookie: again })).status).toBe(200);
    expect(gate.idleMs()).toBe(0);
  });
});
