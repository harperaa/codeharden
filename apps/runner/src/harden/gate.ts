import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { HardenGateListen } from "@codeden/contracts";

/**
 * The token gate of a public preview link (CodeHarden, phase C9, design §10.4): a small reverse
 * proxy the runner starts in front of a session's dev preview, on a port of its own. Only this
 * port is opened at the provider, never the dev server's, and its port URL has no access control
 * of its own, so this is the lock.
 *
 * - The link carries a random token once (`?t=`). The gate holds only its SHA-256 (the server
 *   sends nothing else), compares digests in constant time, and on a match forgets it, sets an
 *   HttpOnly, Secure, SameSite=Lax cookie scoped to this host (`__Host-`), and redirects to the
 *   same address without the token. A second use of the token fails.
 * - Anything without that cookie gets a bare 401 that says nothing of what is behind it.
 * - It forwards only to the preview's own port on the sandbox's loopback, whatever the request
 *   names: an absolute-form request line is refused, the `Host` header is replaced, and the path
 *   can't name another host. Its own cookie and the hop-by-hop headers are taken out first; it
 *   adds no CORS headers. WebSocket upgrades (hot reload) pass the same check.
 * - Headers are capped at 16 KiB and a request body at 16 MiB.
 *
 * Nothing here logs a request, a token or a cookie.
 */

export const GATE_COOKIE = "__Host-codeharden-gate";
export const GATE_MAX_HEADER_BYTES = 16 * 1024;
export const GATE_MAX_BODY_BYTES = 16 * 1024 * 1024;

/** Headers that belong to one connection, never passed on (RFC 9110 §7.6.1), and the proxy's. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Headers a client could use to make the app believe it was reached some other way. */
const CLIENT_ROUTING = new Set([
  "host",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
]);

function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/** Equal digests, compared in constant time. */
function same(a: Buffer, b: Buffer | null): boolean {
  return b !== null && a.length === b.length && timingSafeEqual(a, b);
}

/** The values of `name` in a `Cookie` header, and the header without them. */
export function splitCookies(
  header: string | undefined,
  name: string,
): { values: string[]; rest: string | null } {
  const values: string[] = [];
  const rest: string[] = [];
  for (const part of (header ?? "").split(";")) {
    const pair = part.trim();
    if (!pair) continue;
    const at = pair.indexOf("=");
    const key = at < 0 ? pair : pair.slice(0, at);
    if (key === name) values.push(at < 0 ? "" : pair.slice(at + 1));
    else rest.push(pair);
  }
  return { values, rest: rest.length > 0 ? rest.join("; ") : null };
}

/** The connection's own headers: the fixed hop-by-hop set and whatever `Connection` names. */
function connectionHeaders(headers: IncomingHttpHeaders): Set<string> {
  const named = String(headers.connection ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...HOP_BY_HOP, ...named]);
}

/** A request path the gate passes on: origin-form only, never a host of its own. */
function originForm(url: string | undefined): URL | null {
  if (!url?.startsWith("/") || url.startsWith("//") || url.includes("\\")) return null;
  try {
    const parsed = new URL(url, "http://gate.invalid");
    return parsed.host === "gate.invalid" ? parsed : null;
  } catch {
    return null;
  }
}

export interface GateOptions {
  /** The preview's port on the sandbox's loopback: the only place anything is forwarded to. */
  target: number;
  /** The token's SHA-256, in hex. */
  digest: string;
  listen: HardenGateListen;
}

export class TokenGate {
  private token: Buffer | null;
  private cookie: Buffer | null = null;
  private closed = false;
  private readonly sockets = new Set<Duplex>();

  private constructor(
    private readonly server: Server,
    private readonly target: number,
    digest: string,
  ) {
    this.token = Buffer.from(digest, "hex");
  }

  /** Start a gate on a free port. */
  static async open(opts: GateOptions): Promise<TokenGate> {
    const server = createServer({
      maxHeaderSize: GATE_MAX_HEADER_BYTES,
      requestTimeout: 120_000,
      headersTimeout: 30_000,
    });
    const gate = new TokenGate(server, opts.target, opts.digest);
    server.maxConnections = 256;
    server.on("connection", (socket) => gate.track(socket));
    server.on("request", (req, res) => gate.handle(req, res));
    server.on("upgrade", (req, socket, head) => gate.upgrade(req, socket, head));
    server.on("clientError", (_error, socket) => {
      if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      else socket.destroy();
    });
    const host = opts.listen === "all" ? "0.0.0.0" : "127.0.0.1";
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    return gate;
  }

  get port(): number {
    const address = this.server.address();
    return typeof address === "object" && address ? address.port : 0;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Close it: the token and the cookie stop working, and every open connection ends. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.token = null;
    this.cookie = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private track(socket: Duplex): void {
    if (this.closed) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
  }

  /** The request carries the gate's cookie. */
  private signedIn(header: string | undefined): boolean {
    if (this.closed || !this.cookie) return false;
    const { values } = splitCookies(header, GATE_COOKIE);
    return values.some((value) => same(sha256(value), this.cookie));
  }

  /** Trade the link's token for a cookie, once: true when `presented` is the token. */
  private exchange(presented: string): string | null {
    const digest = sha256(presented);
    if (this.closed || !same(digest, this.token)) return null;
    this.token = null;
    const cookie = randomBytes(32).toString("base64url");
    this.cookie = sha256(cookie);
    return cookie;
  }

  /** A bare answer that says nothing of what is behind the gate; true: the request is answered. */
  private deny(res: ServerResponse, status: 400 | 401 | 413 | 502): true {
    const text =
      { 400: "Bad request", 401: "Unauthorized", 413: "Too large", 502: "Bad gateway" }[status] ??
      "";
    res.writeHead(status, {
      "content-type": "text/plain; charset=utf-8",
      "content-length": Buffer.byteLength(text),
      "cache-control": "no-store",
      connection: "close",
    });
    res.end(text);
    return true;
  }

  private handle(req: IncomingMessage, res: ServerResponse): boolean {
    const url = originForm(req.url);
    if (!url || req.method === "CONNECT") return this.deny(res, 400);
    const token = url.searchParams.get("t");
    if (token !== null) {
      url.searchParams.delete("t");
      const clean = `${url.pathname}${url.search}`;
      // Already in: the link opened again from the history goes to the page, not to a 401.
      const cookie = this.signedIn(req.headers.cookie) ? null : this.exchange(token);
      if (!cookie && !this.signedIn(req.headers.cookie)) return this.deny(res, 401);
      res.writeHead(303, {
        location: clean,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-length": 0,
        ...(cookie
          ? { "set-cookie": `${GATE_COOKIE}=${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax` }
          : {}),
      });
      res.end();
      return true;
    }
    if (!this.signedIn(req.headers.cookie)) return this.deny(res, 401);
    const declared = Number(req.headers["content-length"] ?? 0);
    if (Number.isFinite(declared) && declared > GATE_MAX_BODY_BYTES) return this.deny(res, 413);
    this.forward(req, res, `${url.pathname}${url.search}`);
    return true;
  }

  /** The request's headers as the preview gets them. */
  private headersFor(req: IncomingMessage, keepUpgrade: boolean): OutgoingHttpHeaders {
    const drop = connectionHeaders(req.headers);
    const out: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || CLIENT_ROUTING.has(name) || name === "cookie") continue;
      if (drop.has(name) && !(keepUpgrade && (name === "upgrade" || name === "connection"))) {
        continue;
      }
      out[name] = value;
    }
    const { rest } = splitCookies(req.headers.cookie, GATE_COOKIE);
    if (rest) out.cookie = rest;
    out.host = `localhost:${this.target}`;
    if (keepUpgrade) {
      out.connection = "Upgrade";
      out.upgrade = "websocket";
    }
    return out;
  }

  private forward(req: IncomingMessage, res: ServerResponse, path: string): void {
    const upstream = httpRequest({
      host: "127.0.0.1",
      port: this.target,
      method: req.method,
      path,
      headers: this.headersFor(req, false),
    });
    let sent = 0;
    req.on("data", (chunk: Buffer) => {
      sent += chunk.length;
      if (sent > GATE_MAX_BODY_BYTES) {
        upstream.destroy();
        if (!res.headersSent) this.deny(res, 413);
        req.destroy();
      }
    });
    req.pipe(upstream);
    upstream.on("response", (answer) => {
      const drop = connectionHeaders(answer.headers);
      const headers: OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value !== undefined && !drop.has(name)) headers[name] = value;
      }
      res.writeHead(answer.statusCode ?? 502, headers);
      answer.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) this.deny(res, 502);
      else res.destroy();
    });
    res.on("close", () => upstream.destroy());
  }

  /** A WebSocket upgrade: the same cookie, then bytes both ways to the preview's port. */
  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const refuse = (status: string): boolean => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return true;
    };
    const url = originForm(req.url);
    if (!url || url.searchParams.has("t")) return refuse("400 Bad Request");
    if (String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
      return refuse("400 Bad Request");
    }
    if (!this.signedIn(req.headers.cookie)) return refuse("401 Unauthorized");
    const upstream: Socket = connect(this.target, "127.0.0.1");
    this.track(upstream);
    upstream.once("connect", () => {
      const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`];
      for (const [name, value] of Object.entries(this.headersFor(req, true))) {
        for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const end = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", end);
    socket.on("error", end);
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
    return true;
  }
}
