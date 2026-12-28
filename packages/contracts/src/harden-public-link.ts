import { z } from "zod";
import { Id, Timestamp } from "./common";
import { HardenPreviewRunId } from "./harden-preview";
import { CloudBackendId } from "./harden-sandboxes";

/**
 * A public link to a session's dev preview in a cloud sandbox (CodeHarden, phase C9,
 * `docs/codeharden-cloud-sandboxes.md` §10.4, the owner's decision of §14 question 4): opt-in per
 * preview, made on this computer only, never for factory or automation sessions, and off until a
 * person allows it for the backend on the Sandboxes page.
 *
 * The provider's port URL has no access control of its own, so the runner puts a token gate in
 * front of the preview (`apps/runner/src/harden/gate.ts`) and only the gate's port is opened.
 * The link carries a random token once (`?t=`); the gate trades it for an HttpOnly cookie on that
 * host and forgets it. The server makes the token, sends the runner only its SHA-256 digest, shows
 * the link once and keeps nothing of the token: it is in no file, log, event or journal.
 */

/** How many random bytes a link's token has (256 bits). */
export const HARDEN_PUBLIC_LINK_TOKEN_BYTES = 32;

/**
 * A link's token as it travels in the URL: 43 base64url characters (256 bits). Deliberately not
 * the proxy placeholder's shape (`HARDEN_PLACEHOLDER`, `ch-ph-` and hex), so neither can stand in
 * for the other.
 */
export const HARDEN_PUBLIC_LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The token's SHA-256, in hex: all the runner ever gets of it. */
export const HardenGateDigest = z.string().regex(/^[0-9a-f]{64}$/);

const GatePort = z.int().min(1024).max(65535);

/**
 * Where the gate listens in the sandbox: `loopback` where the provider's router reaches the
 * sandbox's own loopback (the scripted backend, on this computer), `all` where it reaches the
 * sandbox's network address (a cloud VM, whose only network is the provider's). The server
 * decides it from the driver, never the runner.
 */
export const HardenGateListen = z.enum(["loopback", "all"]);
export type HardenGateListen = z.infer<typeof HardenGateListen>;

/**
 * `harden.gate.open`: start the token gate for the session's running preview `run`, forwarding
 * only to `port` on the sandbox's loopback (one of the ports the runner gave that run). A gate
 * already open for the session is closed first, so its cookie stops working.
 */
export const HardenGateOpenCommand = z.object({
  name: z.literal("harden.gate.open"),
  sessionId: Id,
  run: HardenPreviewRunId,
  port: GatePort,
  digest: HardenGateDigest,
  listen: HardenGateListen,
});
export type HardenGateOpenCommand = z.infer<typeof HardenGateOpenCommand>;

/** The port the gate listens on; the server opens only this one at the provider. */
export const HardenGateOpened = z.object({ run: HardenPreviewRunId, port: GatePort });
export type HardenGateOpened = z.infer<typeof HardenGateOpened>;

/** `harden.gate.close`: close the session's gate, its connections and its cookie. */
export const HardenGateCloseCommand = z.object({
  name: z.literal("harden.gate.close"),
  sessionId: Id,
});
export type HardenGateCloseCommand = z.infer<typeof HardenGateCloseCommand>;

export const HardenGateClosed = z.object({
  /** False when no gate was open for the session. */
  closed: z.boolean(),
});
export type HardenGateClosed = z.infer<typeof HardenGateClosed>;

/**
 * Whether `text` is an origin a gate may be told it answers on: `https://<host>[:port]`, or plain
 * http on this machine's loopback (the scripted backend), with no path, query or credentials.
 */
export function isHardenGateOrigin(text: string): boolean {
  try {
    const url = new URL(text);
    if (url.username || url.password || url.origin !== text) return false;
    return url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/** A gate's public origin, as the provider gave it for the gate's port. */
export const HardenGateOrigin = z.string().max(500).refine(isHardenGateOrigin, {
  error: "Not an origin a gate answers on",
});

/**
 * `harden.gate.origin` (the final review, minor 10): the origin the provider gave the gate's
 * port, sent once the port is open and before the link is shown. Until it is set the gate trades
 * no token; afterwards a request whose `Origin` names another site is refused (403) for the token
 * exchange, WebSocket upgrades and anything but GET, HEAD and OPTIONS.
 */
export const HardenGateOriginCommand = z.object({
  name: z.literal("harden.gate.origin"),
  sessionId: Id,
  run: HardenPreviewRunId,
  origin: HardenGateOrigin,
});
export type HardenGateOriginCommand = z.infer<typeof HardenGateOriginCommand>;

export const HardenGateOriginSet = z.object({
  /** False when the run has no gate open now. */
  set: z.boolean(),
});
export type HardenGateOriginSet = z.infer<typeof HardenGateOriginSet>;

/** The gate's commands, spread into upstream's `RunnerCommand` union with the fork's others. */
export const HardenGateRunnerCommands = [
  HardenGateOpenCommand,
  HardenGateCloseCommand,
  HardenGateOriginCommand,
] as const;

/** Their results. */
export const HardenGateRunnerCommandResults = {
  "harden.gate.open": HardenGateOpened,
  "harden.gate.close": HardenGateClosed,
  "harden.gate.origin": HardenGateOriginSet,
} as const;

/** What the server records of a link (its file) and shows of it: never the URL. */
const HardenPublicLinkBase = z.object({
  sessionId: Id,
  projectId: Id.nullable(),
  backend: CloudBackendId,
  createdAt: Timestamp,
});

/**
 * A link that exists, as the strip, the Dev Servers page and the API show it: never the URL.
 * `expiresAt`: when its backend's link lifetime (`publicLinkMinutes`) revokes it.
 */
export const HardenPublicLinkInfo = HardenPublicLinkBase.extend({ expiresAt: Timestamp });
export type HardenPublicLinkInfo = z.infer<typeof HardenPublicLinkInfo>;

/**
 * `GET /api/harden/sandboxes/sessions/:id/public-link`: whether the session's preview may get a
 * public link now (and why not), and the link it has, if any. `remote`: the request came from
 * another device, which may revoke but never make one.
 */
export const HardenPublicLinkState = z.object({
  sessionId: Id,
  /** A link can be made now (from this computer). */
  available: z.boolean(),
  /** Why not; null when it can be. */
  reason: z.string().max(500).nullable(),
  link: HardenPublicLinkInfo.nullable(),
  remote: z.boolean(),
  /** The backend's link lifetime in minutes (the dialog says it); null outside a sandbox. */
  maxMinutes: z.int().positive().nullable().default(null),
});
export type HardenPublicLinkState = z.infer<typeof HardenPublicLinkState>;

/** `POST …/public-link`'s body: the person confirmed the dialog's warning. */
export const MakeHardenPublicLink = z.object({ confirm: z.literal(true) });
export type MakeHardenPublicLink = z.infer<typeof MakeHardenPublicLink>;

/**
 * `POST …/public-link`: the link, shown once. The server keeps no copy of its token: closing the
 * dialog is the last time anyone sees it in the app.
 */
export const HardenPublicLinkMade = z.object({
  url: z.url().max(2000),
  state: HardenPublicLinkState,
});
export type HardenPublicLinkMade = z.infer<typeof HardenPublicLinkMade>;

/** `GET /api/harden/sandboxes/public-links`: every link that exists now (the Dev Servers page). */
export const HardenPublicLinks = z.object({ links: z.array(HardenPublicLinkInfo) });
export type HardenPublicLinks = z.infer<typeof HardenPublicLinks>;

/**
 * `<home>/harden-public-links.json` (mode 0600): the ports the server opened for links, so a
 * restart closes what a crash left open. Names and numbers only: no token, no URL.
 */
export const HardenPublicLinksFile = z.object({
  version: z.literal(1),
  links: z
    .array(
      HardenPublicLinkBase.extend({
        /** The sandbox's name at its provider. */
        sandbox: z.string().min(1).max(200),
        /** The gate's port: the one port opened there. */
        gatePort: GatePort,
      }),
    )
    .max(1000),
});
export type HardenPublicLinksFile = z.infer<typeof HardenPublicLinksFile>;
export type HardenPublicLinkRecord = HardenPublicLinksFile["links"][number];

/** What the confirm dialog says before a link is made; the server's refusal texts match it. */
export const HARDEN_PUBLIC_LINK_WARNING = [
  "Anyone with the link can see this preview until it is revoked: the first browser that opens it gets in and stays in.",
  "The provider gives the address no access control of its own; the token in the link is the only lock.",
  "It is revoked when its time is up (the backend's link lifetime, below), or sooner: when you revoke it, the preview or the sandbox stops, or public links are switched off.",
  "The link alone doesn't keep the sandbox running: only use does (a request through the link, or the session's browser panel). When nobody uses the preview for the idle stop's minutes, the sandbox stops as any idle sandbox does, and the link ends with it.",
] as const;

/** Why the server revoked a link by itself (its log; the strip just shows it gone). */
export const HARDEN_PUBLIC_LINK_ENDS = {
  expired: "its time was up",
  off: "public links were switched off for its backend, or the backend is off or not set up",
} as const;

/** Why a session's preview can't get a link: the reasons the server gives, word for word. */
export const HARDEN_PUBLIC_LINK_REASONS = {
  remote: "Public links are made on this computer only.",
  notPerson:
    "Public links are only for sessions a person started, never factory or automation work.",
  notSandbox: "Public links are for previews in a cloud sandbox.",
  notAvailable: "Not available: this backend can't open a public port.",
  notAllowed: "Public preview links are off for this backend (Settings › Sandboxes).",
  notRunning: "The preview isn't running.",
  stopped: "The sandbox is stopped.",
} as const;
