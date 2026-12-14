import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";

/**
 * The token gate's HTTP rules (CodeHarden, phase C9 and the final review; `gate.ts` uses them):
 * which headers belong to one connection, which a client could route with, the gate's own cookie
 * in both directions, the request paths it passes on, and whose `Origin` it accepts.
 */

/** The gate's cookie: host-only (`__Host-`), so no other host can set or read it. */
export const GATE_COOKIE = "__Host-codeharden-gate";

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
export const CLIENT_ROUTING = new Set([
  "host",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
]);

export function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/** Equal digests, compared in constant time. */
export function same(a: Buffer, b: Buffer | null): boolean {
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

/**
 * Whether a `Set-Cookie` value from the dev server names the gate's own cookie (the final review,
 * minor 11): such a value is dropped, so the app behind the gate can neither replace nor clear
 * it. Compared without case, as browsers treat the `__Host-` prefix.
 */
export function setsGateCookie(value: string): boolean {
  const name = value.split(";")[0]?.split("=")[0]?.trim() ?? "";
  return name.toLowerCase() === GATE_COOKIE.toLowerCase();
}

/** A dev server's `Set-Cookie` values without any that set the gate's cookie. */
export function withoutGateCookie(
  values: string | string[] | undefined,
): string[] | string | undefined {
  if (values === undefined) return undefined;
  const all = Array.isArray(values) ? values : [values];
  const kept = all.filter((v) => !setsGateCookie(v));
  return kept.length > 0 ? kept : undefined;
}

/**
 * A dev server's answer to a WebSocket upgrade (its status line and headers, up to the blank
 * line), without any `Set-Cookie` line that sets the gate's cookie or any `Clear-Site-Data`; null
 * when it is refused whole: a folded line (obs-fold, a line that starts with a space or a tab) could
 * carry a cookie past the line check, so an answer with one isn't passed on (the review of the
 * fixes, a nit).
 */
export function withoutGateCookieLines(head: string): string | null {
  const lines = head.split("\r\n");
  if (lines.slice(1).some((line) => /^[ \t]/.test(line) || line.includes("\n"))) return null;
  return lines
    .filter((line, index) => {
      if (index === 0) return true;
      const at = line.indexOf(":");
      if (at < 0) return false;
      const name = line.slice(0, at).trim().toLowerCase();
      if (ANSWER_DROPPED.has(name)) return false;
      if (name !== "set-cookie") return true;
      return !setsGateCookie(line.slice(at + 1).trim());
    })
    .join("\r\n");
}

/**
 * Headers the gate reads or sets itself, which a `Connection` header may never name (the review of
 * the fixes, minor 14): naming `content-length` made the gate drop it, so a GET's body reached the
 * dev server unframed, as a second request with a `Host` of its own. A request that names one is
 * refused, not cleaned.
 */
const NEVER_HOP = new Set(["content-length", "transfer-encoding", "host", "cookie", "origin"]);

/** How a request's body is framed, once the gate has accepted its framing. */
export type BodyFraming = { length: string } | "chunked" | null;

/**
 * The request's framing, or `"refused"` (the review of the fixes, minor 14). Read from the raw
 * headers, so a repeated header can't hide behind Node's joining: exactly one `Content-Length` of
 * plain digits, or exactly one `Transfer-Encoding: chunked`, or neither; never both; and no
 * `Connection` that names a header in `NEVER_HOP`. An upgrade carries no body at all.
 */
export function requestFraming(
  rawHeaders: readonly string[],
  upgrade = false,
): BodyFraming | "refused" {
  const lengths: string[] = [];
  const encodings: string[] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = (rawHeaders[i] ?? "").toLowerCase();
    const value = rawHeaders[i + 1] ?? "";
    if (name === "content-length") lengths.push(value.trim());
    else if (name === "transfer-encoding") encodings.push(value.trim().toLowerCase());
    else if (name === "connection") {
      const named = value.split(",").map((h) => h.trim().toLowerCase());
      if (named.some((h) => NEVER_HOP.has(h))) return "refused";
    }
  }
  if (lengths.length > 1 || encodings.length > 1) return "refused";
  if (lengths.length > 0 && encodings.length > 0) return "refused";
  const [length] = lengths;
  const [encoding] = encodings;
  if (length !== undefined && !/^\d{1,16}$/.test(length)) return "refused";
  if (encoding !== undefined && encoding !== "chunked") return "refused";
  if (upgrade) {
    if (encoding !== undefined || (length !== undefined && Number(length) !== 0)) return "refused";
    return null;
  }
  if (encoding) return "chunked";
  return length !== undefined && Number(length) > 0 ? { length } : null;
}

/**
 * A dev server's answer headers the gate never passes on (the review of the fixes, a nit):
 * `Clear-Site-Data` would clear the gate's cookie with the app's own, ending the visit.
 */
export const ANSWER_DROPPED = new Set(["clear-site-data"]);

/** The connection's own headers: the fixed hop-by-hop set and whatever `Connection` names. */
export function connectionHeaders(headers: IncomingHttpHeaders): Set<string> {
  const named = String(headers.connection ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...HOP_BY_HOP, ...named]);
}

/**
 * A request's headers as the preview gets them: without the gate's cookie, the hop-by-hop
 * headers, the client's routing headers and its framing (the gate sets framing itself, from what
 * it accepted), with `Host` the preview's own. An upgrade keeps `Upgrade: websocket`.
 */
export function forwardedHeaders(
  headers: IncomingHttpHeaders,
  target: number,
  keepUpgrade: boolean,
): OutgoingHttpHeaders {
  const drop = connectionHeaders(headers);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || CLIENT_ROUTING.has(name) || name === "cookie") continue;
    if (name === "content-length" || name === "transfer-encoding") continue;
    if (drop.has(name) && !(keepUpgrade && (name === "upgrade" || name === "connection"))) {
      continue;
    }
    out[name] = value;
  }
  const { rest } = splitCookies(headers.cookie, GATE_COOKIE);
  if (rest) out.cookie = rest;
  out.host = `localhost:${target}`;
  if (keepUpgrade) {
    out.connection = "Upgrade";
    out.upgrade = "websocket";
  }
  return out;
}

/**
 * The dev server's answer headers as the visitor gets them: without the hop-by-hop ones,
 * `Clear-Site-Data`, or a `Set-Cookie` of the gate's own cookie (the final review, minor 11).
 */
export function answerHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const drop = connectionHeaders(headers);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || drop.has(name) || ANSWER_DROPPED.has(name)) continue;
    if (name === "set-cookie") {
      const kept = withoutGateCookie(value);
      if (kept !== undefined) out[name] = kept;
      continue;
    }
    out[name] = value;
  }
  return out;
}

/**
 * A request path the gate passes on: origin-form only, never a host of its own. Checked before
 * and after the WHATWG parser normalises it: `/.//evil.example/x` parses to the path
 * `//evil.example/x`, which a redirect's `Location` would read as another host (the final review,
 * minor 9), so a path that starts with `//` once parsed is refused too.
 */
export function originForm(url: string | undefined): URL | null {
  if (!url?.startsWith("/") || url.startsWith("//") || url.includes("\\")) return null;
  try {
    const parsed = new URL(url, "http://gate.invalid");
    if (parsed.host !== "gate.invalid" || parsed.pathname.startsWith("//")) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Methods a browser sends cross-site without asking first: they change nothing by themselves. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a request may pass by its `Origin` (the final review, minor 10). The gate's own origin,
 * once the server has told it, is the only one accepted where an `Origin` counts: the token
 * exchange, WebSocket upgrades and every method but GET, HEAD and OPTIONS. No `Origin` at all is
 * accepted (a top-level navigation, a client that isn't a browser: the cookie is still needed);
 * `null` and any other site's are refused. Before the origin is known, nothing that counts passes.
 */
export function originAllowed(
  headers: IncomingHttpHeaders,
  own: string | null,
  kind: "exchange" | "upgrade" | { method: string | undefined },
): boolean {
  const counts =
    kind === "exchange" ||
    kind === "upgrade" ||
    !SAFE_METHODS.has((kind.method ?? "GET").toUpperCase());
  if (!counts) return true;
  const origin = headers.origin;
  if (origin === undefined) return own !== null || kind !== "exchange";
  return own !== null && origin === own;
}
