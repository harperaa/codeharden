import { createHash, randomBytes } from "node:crypto";
import { type IncomingHttpHeaders, request } from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GATE_COOKIE, GATE_MAX_HEADER_BYTES, TokenGate } from "../src/harden/gate";

/**
 * The final verification of the cloud sandboxes, the runner's token gate on the upgrade path: a
 * dev server that answers a WebSocket upgrade with anything but a 101, and keeps the connection
 * open, must never get the raw bytes the client sent after its upgrade request (a request hidden
 * there would skip the gate's Host, path, body and cookie checks). A 101 still gets them, before
 * and after it, so hot reload keeps working. A raw loopback dev server that records every byte it
 * receives; a raw client through the real gate.
 */

const OWN = "https://sb-test.vercel.run";
const SMUGGLED = "GET /smuggled HTTP/1.1\r\nHost: evil.example\r\n\r\n";

let up: Server;
let upPort: number;
/** Every byte the dev server received, over every connection. */
let received: string;
let upOpened: number;
let upClosed: number;
let gate: TokenGate;
let secret: { value: string; digest: string };

/** The dev server's answer to an upgrade request, by its path. */
const ANSWERS: Record<string, string> = {
  "/refuse":
    "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Length: 3\r\nConnection: keep-alive\r\n\r\nno!",
  "/page": `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\nClear-Site-Data: "cookies"\r\nSet-Cookie: ${GATE_COOKIE}=forged\r\nSet-Cookie: theme=dark\r\n\r\n5\r\nhello\r\n0\r\n\r\n`,
  "/hmr": "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
};

/** The hidden request reached the dev server (what the gate must prevent). */
function smuggledIn(): boolean {
  return received.includes("/smuggled");
}

async function waitUntil(check: () => boolean, ms = 5_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function get(path: string) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: gate.port, path, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function signIn(): Promise<string> {
  const answer = await get(`/?t=${secret.value}`);
  return (answer.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
}

function upgrade(path: string, cookie: string): string {
  return `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`;
}

/** A raw client through the gate: what it got, and whether the gate closed it. */
function client(): { socket: Socket; got: () => string; closed: () => boolean } {
  const socket = connect(gate.port, "127.0.0.1");
  let got = "";
  let closed = false;
  socket.on("data", (d) => {
    got += d.toString("latin1");
  });
  socket.on("error", () => undefined);
  socket.on("close", () => {
    closed = true;
  });
  return { socket, got: () => got, closed: () => closed };
}

beforeEach(async () => {
  received = "";
  upOpened = 0;
  upClosed = 0;
  up = createServer((socket) => {
    upOpened++;
    let head = "";
    let upgraded = false;
    socket.on("error", () => undefined);
    socket.on("close", () => {
      upClosed++;
    });
    socket.on("data", (d) => {
      const text = d.toString("latin1");
      received += text;
      if (upgraded) {
        socket.write(d);
        return;
      }
      head += text;
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      const path = head.split(" ")[1] ?? "";
      const answer = ANSWERS[path];
      // `/never` gets no answer at all; everything else stays open, as keep-alive allows.
      if (answer) socket.write(answer);
      if (path === "/hmr") {
        upgraded = true;
        const rest = head.slice(end + 4);
        if (rest) socket.write(rest);
      }
    });
  });
  await new Promise<void>((r) => up.listen(0, "127.0.0.1", r));
  const address = up.address();
  upPort = typeof address === "object" && address ? address.port : 0;
  const value = randomBytes(32).toString("base64url");
  secret = { value, digest: createHash("sha256").update(value).digest("hex") };
  gate = await TokenGate.open({
    target: upPort,
    digest: secret.digest,
    listen: "loopback",
    origin: OWN,
  });
});
afterEach(async () => {
  await gate?.close();
  up.close();
});

describe("the gate's upgrade path", () => {
  it("passes a refused upgrade's one answer and closes: the bytes after it never reach the dev server", async () => {
    const cookie = await signIn();
    const c = client();
    c.socket.on("connect", () => {
      c.socket.write(`${upgrade("/refuse", cookie)}${SMUGGLED}`);
      setImmediate(() => c.socket.write(SMUGGLED));
    });
    await waitUntil(() => smuggledIn() || (c.closed() && upClosed === upOpened && upOpened > 0));
    expect(received).toContain("GET /refuse HTTP/1.1");
    expect(received).not.toContain("/smuggled");
    expect(received).not.toContain("evil.example");
    const got = c.got();
    expect(got).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
    expect(got.toLowerCase()).toContain("connection: close");
    expect(got.endsWith("\r\n\r\nno!")).toBe(true);
    expect(got.match(/HTTP\/1\.1/g)).toHaveLength(1);
  });

  it("does the same for a 200 with a body, filtered as every answer is", async () => {
    const cookie = await signIn();
    const c = client();
    c.socket.on("connect", () => {
      c.socket.write(`${upgrade("/page", cookie)}${SMUGGLED}`);
      setImmediate(() => c.socket.write(SMUGGLED));
    });
    await waitUntil(() => smuggledIn() || (c.closed() && upClosed === upOpened && upOpened > 0));
    expect(received).toContain("GET /page HTTP/1.1");
    expect(received).not.toContain("/smuggled");
    const got = c.got();
    expect(got).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(got.toLowerCase()).toContain("connection: close");
    expect(got).toContain("set-cookie: theme=dark");
    expect(got).not.toContain("forged");
    expect(got.toLowerCase()).not.toContain("clear-site-data");
    expect(got.endsWith("\r\n\r\nhello")).toBe(true);
    expect(got.match(/HTTP\/1\.1/g)).toHaveLength(1);
  });

  it("closes a client that sends too much before the dev server has answered", async () => {
    const cookie = await signIn();
    const c = client();
    const junk = "x".repeat(GATE_MAX_HEADER_BYTES + 1);
    c.socket.on("connect", () => c.socket.write(upgrade("/never", cookie)));
    await waitUntil(() => received.includes("GET /never HTTP/1.1"));
    c.socket.write(junk);
    await waitUntil(() => received.includes("xxxx") || (c.closed() && upClosed === upOpened));
    // A boolean, so a failure doesn't print 16 KiB of it.
    expect(received.includes("xxxx")).toBe(false);
    expect(c.got()).toBe("");
  });

  it("gives a 101 the bytes sent before and after it, in order, so hot reload works", async () => {
    const cookie = await signIn();
    const c = client();
    c.socket.on("connect", () => {
      c.socket.write(`${upgrade("/hmr", cookie)}early-1;`);
      setImmediate(() => c.socket.write("early-2;"));
    });
    await waitUntil(() => c.got().includes("101 Switching Protocols\r\n"));
    c.socket.write("late;");
    await waitUntil(() => c.got().includes("late;"));
    const got = c.got();
    expect(got).toMatch(/^HTTP\/1\.1 101 /);
    // The dev server echoes what it gets after its 101: everything, once, in the order sent.
    expect(got.slice(got.indexOf("\r\n\r\n") + 4)).toBe("early-1;early-2;late;");
    expect(received.slice(received.indexOf("\r\n\r\n") + 4)).toBe("early-1;early-2;late;");
    expect(c.closed()).toBe(false);
    c.socket.destroy();
  });
});
