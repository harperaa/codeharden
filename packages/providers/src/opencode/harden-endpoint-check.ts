import { tmpdir } from "node:os";
import type { HardenHeldEndpoint } from "@codeden/contracts";
import type { ResolvedCommand } from "../util/exec";
import { locateOpenCode } from "./locate";
import { type CatalogPolling, type OcCatalog, readProviderCatalog } from "./ready";
import { OpenCodeServer } from "./server";

/** How long the check may take, server start-up included. */
export const HARDEN_ENDPOINT_CHECK_TIMEOUT_MS = 30_000;

export interface HardenEndpointCheck {
  /** OpenCode lists the endpoint's provider and its default model. */
  resolved: boolean;
  /** What it found, in a sentence; never a value of `env`. */
  detail: string;
}

/**
 * Whether OpenCode, given the variables a sandbox's runner holds for the endpoint (the key and the
 * inline config), resolves the endpoint's provider and default model (CodeHarden, the sign-in
 * test of OpenCode's OpenAI-compatible endpoint). It starts a private `opencode serve` in the temp
 * folder with them and reads its provider and model lists, as the model list's probe does: no
 * session is made and no model is called. The answer says what OpenCode listed, never the key.
 */
export async function hardenCheckOpenCodeEndpoint(
  env: Record<string, string>,
  endpoint: Pick<HardenHeldEndpoint, "providerId" | "model">,
  opts: {
    exe?: ResolvedCommand;
    timeoutMs?: number;
    catalog?: CatalogPolling;
    /** Tests read a scripted catalog instead of a server. */
    read?: (env: Record<string, string>) => Promise<OcCatalog>;
  } = {},
): Promise<HardenEndpointCheck> {
  const wanted = `${endpoint.providerId}/${endpoint.model}`;
  let catalog: OcCatalog;
  try {
    catalog = opts.read
      ? await opts.read(env)
      : await readWithServer(
          env,
          opts.exe,
          opts.timeoutMs ?? HARDEN_ENDPOINT_CHECK_TIMEOUT_MS,
          opts,
        );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { resolved: false, detail: `OpenCode didn't answer: ${message}` };
  }
  const provider = catalog.providers.some((p) => p.id === endpoint.providerId);
  const model = catalog.models.some(
    (m) => m.providerID === endpoint.providerId && m.id === endpoint.model,
  );
  if (provider && model) {
    return {
      resolved: true,
      detail: `OpenCode resolves ${wanted} from the endpoint's config (no model was called)`,
    };
  }
  return {
    resolved: false,
    detail: provider
      ? `OpenCode lists the provider "${endpoint.providerId}" but not the model ${wanted}`
      : `OpenCode doesn't list the provider "${endpoint.providerId}": its config wasn't taken`,
  };
}

async function readWithServer(
  env: Record<string, string>,
  exe: ResolvedCommand | undefined,
  timeoutMs: number,
  opts: { catalog?: CatalogPolling },
): Promise<OcCatalog> {
  const command = exe ?? locateOpenCode();
  if (!command) throw new Error("opencode isn't installed in this sandbox");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const server = await OpenCodeServer.start(command, {
      cwd: tmpdir(),
      env,
      signal: abort.signal,
      startTimeoutMs: timeoutMs,
      requestTimeoutMs: timeoutMs,
    });
    try {
      return await readProviderCatalog(server.client, abort.signal, opts.catalog);
    } finally {
      await server.close();
    }
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
