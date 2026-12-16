import {
  type CloudBackendSettings,
  type DevPreviewStatus,
  HARDEN_PUBLIC_LINK_ENDS,
  HARDEN_PUBLIC_LINK_REASONS,
  HardenGateOriginSet,
  type HardenPublicLinkInfo,
  type HardenPublicLinkRecord,
  isHardenGateOrigin,
  stripTerminalCodes,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { RunnerPort } from "../../services/runner-port";
import type { CloudExecutionBackend } from "./backend";
import type { HardenSandboxService } from "./wrapper";

/**
 * The pieces of `public-links.ts` that decide nothing alone (split out to keep it under the size
 * guideline): a link as it is shown, the preview's linked port, the origin a driver handed out,
 * and whether a backend still allows its links (the final review's I-C and I-D).
 */

/** What a link needs of the session's preview in its sandbox (`SandboxPreview`). */
export interface LinkedPreview {
  runId: string | null;
  status: DevPreviewStatus;
  url: string | null;
  ports: number[];
}

/** How long a gate's command may take at the sandbox's runner. */
export const GATE_TIMEOUT_MS = 15_000;

/** The gate learns the origin its port got (minor 10); "" when it did, else why not. */
export async function tellOrigin(
  runner: RunnerPort,
  sessionId: string,
  run: string,
  origin: string,
): Promise<string> {
  try {
    const reply = await runner.request(
      { name: "harden.gate.origin", sessionId, run, origin },
      GATE_TIMEOUT_MS,
    );
    const set = HardenGateOriginSet.safeParse(reply);
    return set.success && set.data.set ? "" : HARDEN_PUBLIC_LINK_REASONS.notRunning;
  } catch (error) {
    return `the sandbox's runner couldn't set up the link's gate: ${clean(errorMessage(error))}`;
  }
}

/** The runner's gate for the session closes; a runner that can't be reached is no error. */
export async function closeGate(runner: () => RunnerPort, sessionId: string): Promise<void> {
  try {
    const port = runner();
    if (!port.isConnected()) return;
    await port.request({ name: "harden.gate.close", sessionId }, GATE_TIMEOUT_MS);
  } catch {
    // The port's close is what counts; the gate ends with the run anyway.
  }
}

/** One plain line of a runner's or provider's words. */
export function clean(text: string): string {
  return stripTerminalCodes(text).replace(/\s+/g, " ").trim().slice(0, 300);
}

/** When a link made at `createdAt` is revoked by its backend's lifetime. */
export function expiresAt(
  createdAt: string,
  settings: Pick<CloudBackendSettings, "publicLinkMinutes">,
) {
  return Date.parse(createdAt) + settings.publicLinkMinutes * 60_000;
}

/** A link as the strip, the Dev Servers page and the API show it. Never a URL. */
export function linkInfo(
  record: HardenPublicLinkRecord,
  settings: Pick<CloudBackendSettings, "publicLinkMinutes">,
): HardenPublicLinkInfo {
  return {
    sessionId: record.sessionId,
    projectId: record.projectId,
    backend: record.backend,
    createdAt: record.createdAt,
    expiresAt: new Date(expiresAt(record.createdAt, settings)).toISOString(),
  };
}

/** The preview's linked port: the one its strip opens, and one of the ports its run was given. */
export function linkedPort(preview: LinkedPreview): number | null {
  if (!preview.url) return null;
  try {
    const { port: text } = new URL(preview.url);
    // A URL without a port has "" here, which must not read as port 0.
    if (!text) return null;
    const port = Number(text);
    return preview.ports.includes(port) ? port : null;
  } catch {
    return null;
  }
}

/**
 * The origin a driver gave the gate's port: https anywhere, or plain http on this machine's
 * loopback (the scripted backend, whose "sandbox" is this machine). Nothing else is handed out.
 */
export function linkOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    return isHardenGateOrigin(parsed.origin) ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * Why a backend's open links must close now, or null while they may stay (I-C): public links
 * switched off for it, the backend itself off, or a credential it needs gone.
 */
export async function linksEndOn(
  sandboxes: HardenSandboxService,
  backend: CloudExecutionBackend,
): Promise<string | null> {
  const settings = sandboxes.config.settings(backend.driver);
  if (!settings.publicLinks || !settings.enabled) return HARDEN_PUBLIC_LINK_ENDS.off;
  try {
    if ((await sandboxes.config.missing(backend.driver)).length > 0) {
      return HARDEN_PUBLIC_LINK_ENDS.off;
    }
  } catch {
    // The keychain can't say: the links stay until it can (their lifetime still ends them).
  }
  return null;
}
