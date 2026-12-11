import { request as httpRequest, type OutgoingHttpHeaders } from "node:http";
import type { Duplex } from "node:stream";
import { answerHeaders, withoutGateCookieLines } from "./gate-http";

/**
 * A WebSocket upgrade the token gate has accepted, passed on to the preview (`gate.ts`). Nothing
 * the client sends after its upgrade request reaches the dev server until the dev server has
 * accepted the upgrade with a `101`: until then those bytes are held, at most `maxHeld` of them
 * (past that, both connections close). A request hidden after the upgrade request would otherwise
 * reach the dev server raw, past the gate's `Host`, path, body and cookie checks, whenever the dev
 * server answers with anything else and keeps the connection open.
 *
 * - On a `101` the client gets its head without a `Set-Cookie` of the gate's cookie or a
 *   `Clear-Site-Data`, then the held bytes go to the dev server and bytes flow both ways.
 * - On any other answer the client gets that one answer, its headers filtered as every answer's
 *   are (`answerHeaders`), with `Connection: close`; then both connections close and the held
 *   bytes are dropped, as is anything more the client sends.
 *
 * Node's HTTP parser reads the dev server's answer: it refuses a folded header line, and so does
 * the gate's own check of the 101's lines.
 */
export interface UpgradeRelay {
  /** The client's connection, as the gate's server handed it over. */
  socket: Duplex;
  /** The bytes the server read past the upgrade request: held like the rest. */
  head: Buffer;
  /** The preview's port on the sandbox's loopback. */
  target: number;
  method: string;
  /** An origin-form path the gate has checked. */
  path: string;
  /** The request's headers as the preview gets them (`forwardedHeaders`, with the upgrade). */
  headers: OutgoingHttpHeaders;
  /** The most the client may send before the `101`. */
  maxHeld: number;
  /** The largest answer head the dev server may send. */
  maxHeaderBytes: number;
  /** The client sent something (use of the preview). */
  onClientData: () => void;
  /** The connection to the preview, so closing the gate ends it too. */
  keep: (socket: Duplex) => void;
}

/** A head: its first line, then one `name: value` line per value. */
function headText(first: string, headers: OutgoingHttpHeaders): string {
  const lines = [first];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
  }
  return lines.join("\r\n");
}

/** The 101's head as the dev server wrote it, names in their own case, before filtering. */
function rawHead(statusMessage: string | undefined, rawHeaders: readonly string[]): string {
  const lines = [`HTTP/1.1 101 ${statusMessage ?? ""}`];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    lines.push(`${rawHeaders[i]}: ${rawHeaders[i + 1]}`);
  }
  return lines.join("\r\n");
}

export function relayUpgrade(relay: UpgradeRelay): void {
  const { socket } = relay;
  let state: "waiting" | "open" | "answered" | "done" = "waiting";
  let held: Buffer[] = relay.head.length > 0 ? [relay.head] : [];
  let heldBytes = relay.head.length;
  let preview: Duplex | null = null;

  const upstream = httpRequest({
    host: "127.0.0.1",
    port: relay.target,
    method: relay.method,
    path: relay.path,
    headers: relay.headers,
    // A connection of its own, and the gate's own cap on the answer's head.
    agent: false,
    maxHeaderSize: relay.maxHeaderBytes,
  });
  const end = () => {
    state = "done";
    held = [];
    upstream.destroy();
    preview?.destroy();
    socket.destroy();
  };

  socket.on("data", (chunk: Buffer) => {
    relay.onClientData();
    // Open: the pipe below passes it on. Answered or done: dropped.
    if (state !== "waiting") return;
    heldBytes += chunk.length;
    if (heldBytes > relay.maxHeld) end();
    else held.push(chunk);
  });
  socket.on("error", end);
  socket.on("close", () => {
    upstream.destroy();
    preview?.destroy();
  });
  if (heldBytes > relay.maxHeld) {
    end();
    return;
  }

  upstream.on("socket", (s) => relay.keep(s));
  upstream.on("error", () => {
    if (state !== "done") end();
  });
  upstream.on("upgrade", (answer, s: Duplex, rest: Buffer) => {
    preview = s;
    s.on("error", end);
    s.on("close", () => socket.destroy());
    if (state !== "waiting") {
      s.destroy();
      return;
    }
    const head = withoutGateCookieLines(rawHead(answer.statusMessage, answer.rawHeaders));
    if (head === null) {
      end();
      return;
    }
    state = "open";
    socket.write(`${head}\r\n\r\n`);
    if (rest.length > 0) socket.write(rest);
    for (const chunk of held) s.write(chunk);
    held = [];
    socket.pipe(s);
    s.pipe(socket);
  });
  upstream.on("response", (answer) => {
    if (state !== "waiting") {
      answer.destroy();
      return;
    }
    state = "answered";
    held = [];
    const headers = { ...answerHeaders(answer.headers), connection: "close" };
    const status = `HTTP/1.1 ${answer.statusCode ?? 502} ${answer.statusMessage ?? ""}`;
    socket.write(`${headText(status, headers)}\r\n\r\n`);
    answer.on("error", end);
    answer.on("end", () => {
      state = "done";
      // Its one answer is over: the preview's connection ends now, the client's once it is
      // flushed (not left half open for whatever the client sends next).
      upstream.destroy();
      socket.once("finish", () => socket.destroy());
      socket.end();
    });
    answer.pipe(socket, { end: false });
  });
  upstream.end();
}
