import { randomBytes } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { HardenGateListen } from "@codeden/contracts";
import {
  answerHeaders,
  type BodyFraming,
  forwardedHeaders,
  GATE_COOKIE,
  originAllowed,
  originForm,
  requestFraming,
  same,
  sha256,
  splitCookies,
  withoutGateCookieLines,
} from "./gate-http";
import { DEFAULT_GATE_LIMITS, GateConnections, type GateLimits } from "./gate-limits";
import { insideSandbox, sandboxAddresses } from "./gate-use";

export { GATE_COOKIE, splitCookies } from "./gate-http";

/**
 * The token gate of a public preview link (CodeHarden, phase C9, design §10.4): a small reverse
 * proxy the runner starts in front of a session's dev preview, on a port of its own. Only this
 * port is opened at the provider, never the dev server's, and its port URL has no access control
 * of its own, so this is the lock.
 *
 * - The link carries a random token once (`?t=`). The gate holds only its SHA-256 (the server
 *   sends nothing else), compares digests in constant time, and on a match forgets it, sets an
 *   HttpOnly, Secure, SameSite=Lax cookie scoped to this host (`__Host-`), and redirects to the
 *   same address without the token. A second use of the token fails. It trades no token until the
 *   server has told it the origin the provider gave its port (`setOrigin`).
 * - Anything without that cookie gets a bare 401 that says nothing of what is behind it; a
 *   request whose `Origin` is another site's gets a 403 where it counts (the token exchange,
 *   WebSocket upgrades, anything but GET, HEAD and OPTIONS; `gate-http.ts`).
 * - It forwards only to the preview's own port on the sandbox's loopback, whatever the request
 *   names: an absolute-form request line is refused, the `Host` header is replaced, and the path
 *   can't name another host, before or after normalising. Its own cookie and the hop-by-hop
 *   headers are taken out first, and a `Set-Cookie` of its cookie from the dev server is dropped;
 *   it adds no CORS headers. WebSocket upgrades (hot reload) pass the same checks.
 * - Headers are capped at 16 KiB, a request body at 16 MiB, connections per client and in all,
 *   and slow headers, slow requests and quiet connections time out (`gate-limits.ts`).
 * - A request's framing is read from its raw headers and passed on explicitly: one
 *   `Content-Length` or one `Transfer-Encoding: chunked`, never both, and no `Connection` that
 *   names a framing header, `Host`, `Cookie` or `Origin` (the review of the fixes, minor 14). Each
 *   request goes to the preview on a connection of its own, never reused.
 * - It remembers when it last passed on a request from outside the sandbox (`idleMs`), so the
 *   server can tell a preview someone uses from one nobody looks at. A request from the sandbox's
 *   own loopback or addresses (the agent's own code) isn't use, nor is one it refused.
 *
 * Nothing here logs a request, a token or a cookie.
 */

export const GATE_MAX_HEADER_BYTES = 16 * 1024;
export const GATE_MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface GateOptions {
  /** The preview's port on the sandbox's loopback: the only place anything is forwarded to. */
  target: number;
  /** The token's SHA-256, in hex. */
  digest: string;
  listen: HardenGateListen;
  /** The origin the provider gave the gate's port, when it is known already (tests). */
  origin?: string | null;
  /** Connection caps and timeouts; tests give small ones. */
  limits?: Partial<GateLimits>;
  /** The gate's clock, for `idleMs`; tests give their own. */
  now?: () => number;
  /** The sandbox's own addresses (its interfaces' by default); tests give their own. */
  ownAddresses?: () => ReadonlySet<string>;
}

type Status = 400 | 401 | 403 | 413 | 502;
const TEXT: Record<Status, string> = {
  400: "Bad request",
  401: "Unauthorized",
  403: "Forbidden",
  413: "Too large",
  502: "Bad gateway",
};

export class TokenGate {
  private token: Buffer | null;
  private cookie: Buffer | null = null;
  private closed = false;
  private origin: string | null;
  private used: number | null = null;
  private readonly connections: GateConnections;
  private readonly now: () => number;
  private readonly listen: HardenGateListen;
  private readonly ownAddresses: () => ReadonlySet<string>;

  private constructor(
    private readonly server: Server,
    private readonly target: number,
    opts: GateOptions,
    limits: GateLimits,
  ) {
    this.token = Buffer.from(opts.digest, "hex");
    this.origin = opts.origin ?? null;
    this.connections = new GateConnections(limits);
    this.now = opts.now ?? Date.now;
    this.listen = opts.listen;
    this.ownAddresses = opts.ownAddresses ?? sandboxAddresses;
  }

  /**
   * A request passed on counts as use only when it came from outside the sandbox. Where the gate
   * listens on loopback (the provider's router reaches it there, on this computer), every client
   * is loopback and counts.
   */
  private markUsed(socket: { remoteAddress?: string | undefined }): void {
    if (this.listen === "all" && insideSandbox(socket.remoteAddress, this.ownAddresses())) return;
    this.used = this.now();
  }

  /** Start a gate on a free port. */
  static async open(opts: GateOptions): Promise<TokenGate> {
    const limits = { ...DEFAULT_GATE_LIMITS, ...opts.limits };
    const server = createServer({
      maxHeaderSize: GATE_MAX_HEADER_BYTES,
      requestTimeout: limits.requestTimeoutMs,
      headersTimeout: limits.headersTimeoutMs,
      connectionsCheckingInterval: limits.checkEveryMs,
    });
    const gate = new TokenGate(server, opts.target, opts, limits);
    server.maxConnections = limits.total;
    server.on("connection", (socket: Socket) => gate.track(socket));
    server.on("request", (req, res) => gate.handle(req, res));
    server.on("upgrade", (req, socket, head) => gate.upgrade(req, socket, head));
    server.on("clientError", (error: NodeJS.ErrnoException, socket) => {
      const slow = error.code === "ERR_HTTP_REQUEST_TIMEOUT";
      if (socket.writable && !slow) {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      } else socket.destroy();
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

  /** The origin the provider gave this gate's port (the server says it once the port is open). */
  setOrigin(origin: string): void {
    if (!this.closed) this.origin = origin;
  }

  /** How long ago a request was last passed on to the preview; null when none was yet. */
  idleMs(): number | null {
    return this.used === null ? null : Math.max(0, this.now() - this.used);
  }

  /** Clients' connections open now (tests). */
  get openConnections(): number {
    return this.connections.size;
  }

  /** Close it: the token and the cookie stop working, and every open connection ends. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.token = null;
    this.cookie = null;
    this.connections.destroyAll();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private track(socket: Socket): void {
    if (this.closed) {
      socket.destroy();
      return;
    }
    this.connections.admit(socket, socket.remoteAddress);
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
  private deny(res: ServerResponse, status: Status): true {
    const text = TEXT[status];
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
    const framing = requestFraming(req.rawHeaders);
    if (framing === "refused") return this.deny(res, 400);
    const token = url.searchParams.get("t");
    if (token !== null) {
      if (!originAllowed(req.headers, this.origin, "exchange")) return this.deny(res, 403);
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
    if (!originAllowed(req.headers, this.origin, { method: req.method })) {
      return this.deny(res, 403);
    }
    if (framing !== null && framing !== "chunked" && Number(framing.length) > GATE_MAX_BODY_BYTES) {
      return this.deny(res, 413);
    }
    this.markUsed(req.socket);
    this.forward(req, res, `${url.pathname}${url.search}`, framing);
    return true;
  }

  /** The request's headers as the preview gets them. */
  private headersFor(req: IncomingMessage, keepUpgrade: boolean): OutgoingHttpHeaders {
    return forwardedHeaders(req.headers, this.target, keepUpgrade);
  }

  private forward(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    framing: BodyFraming,
  ): void {
    const headers = this.headersFor(req, false);
    if (framing === "chunked") headers["transfer-encoding"] = "chunked";
    else if (framing) headers["content-length"] = framing.length;
    const upstream = httpRequest({
      host: "127.0.0.1",
      port: this.target,
      method: req.method,
      path,
      headers,
      // A connection of its own: nothing of one request can reach the preview as part of another.
      agent: false,
    });
    // A request waiting on its answer (a slow first compile, a long poll) isn't a quiet one.
    this.connections.pending(req.socket);
    res.on("close", () => this.connections.settled(req.socket));
    if (framing === null) {
      // No body by its framing: nothing more of this connection goes to the preview.
      req.resume();
      upstream.end();
    }
    let sent = 0;
    req.on("data", (chunk: Buffer) => {
      sent += chunk.length;
      if (sent > GATE_MAX_BODY_BYTES) {
        upstream.destroy();
        if (!res.headersSent) this.deny(res, 413);
        req.destroy();
      }
    });
    if (framing !== null) req.pipe(upstream);
    upstream.on("response", (answer) => {
      res.writeHead(answer.statusCode ?? 502, answerHeaders(answer.headers));
      answer.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) this.deny(res, 502);
      else res.destroy();
    });
    res.on("close", () => upstream.destroy());
  }

  /** A WebSocket upgrade: the same cookie and origin, then bytes both ways to the preview's port. */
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
    if (requestFraming(req.rawHeaders, true) === "refused") return refuse("400 Bad Request");
    if (!this.signedIn(req.headers.cookie)) return refuse("401 Unauthorized");
    if (!originAllowed(req.headers, this.origin, "upgrade")) return refuse("403 Forbidden");
    const client = { remoteAddress: (socket as Partial<Socket>).remoteAddress };
    this.markUsed(client);
    this.connections.upgraded(socket);
    const upstream: Socket = connect(this.target, "127.0.0.1");
    this.connections.add(upstream);
    upstream.once("connect", () => {
      const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`];
      for (const [name, value] of Object.entries(this.headersFor(req, true))) {
        for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      this.passAnswerHead(upstream, socket);
      socket.on("data", () => {
        // A message from the browser is use of the preview; the socket merely open isn't.
        this.markUsed(client);
      });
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

  /**
   * The dev server's answer to the upgrade, read up to its blank line and passed on without a
   * `Set-Cookie` of the gate's cookie; then everything after it, as it comes.
   */
  private passAnswerHead(upstream: Socket, socket: Duplex): void {
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buffered.length > GATE_MAX_HEADER_BYTES) {
          upstream.destroy();
          socket.destroy();
        }
        return;
      }
      upstream.off("data", onData);
      const head = withoutGateCookieLines(buffered.subarray(0, end).toString("latin1"));
      if (head === null) {
        upstream.destroy();
        socket.destroy();
        return;
      }
      socket.write(`${head}\r\n\r\n`);
      const rest = buffered.subarray(end + 4);
      if (rest.length > 0) socket.write(rest);
      upstream.pipe(socket);
    };
    upstream.on("data", onData);
  }
}
