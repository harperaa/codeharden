import type { VercelSandbox } from "./port";

/**
 * A Vercel sandbox's public port for a preview's token gate (phase C9, design §10.4). Vercel
 * gives an exposed port a public `https://<subdomain>.vercel.run` address that "anyone with the
 * URL can reach" (docs, "Expose a port"): no access control of its own, so only the gate's port
 * is ever opened, and the gate is the lock. `ports` is "the full desired port list", so the
 * server's own list (one gate, or none) replaces whatever was there.
 */

export interface VercelPortDeps {
  /** The sandbox's handle as the API reports it now; null when it is gone. */
  box(name: string): Promise<VercelSandbox | null>;
  /** A handle call within its deadline, its error scrubbed. */
  within<T>(work: Promise<T>, what: string): Promise<T>;
}

/** The only addresses taken as a port's public URL: https on Vercel's port domain, no path. */
function publicOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    if (!/^[a-z0-9-]+\.vercel\.run$/.test(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Expose `port` of the running sandbox, as its only exposed port; its public origin. */
export async function openVercelPort(
  deps: VercelPortDeps,
  name: string,
  port: number,
): Promise<{ url: string }> {
  const box = await deps.box(name);
  if (!box) throw new Error(`No Vercel sandbox named ${name}`);
  // `update` doesn't resume a stopped sandbox, but a link to a stopped one is no link.
  if (box.status !== "running")
    throw new Error(`The sandbox ${name} isn't running (${box.status})`);
  let routes = await deps.within(box.setPorts([port]), `Exposing a port of ${name}`);
  if (!routes.some((r) => r.port === port)) routes = (await deps.box(name))?.routes ?? [];
  const route = routes.find((r) => r.port === port);
  const origin = route ? publicOrigin(route.url) : null;
  if (!origin) throw new Error(`Vercel gave ${name}'s port ${port} no public address it knows`);
  return { url: origin };
}

/**
 * Stop exposing `port`: no port is left exposed, in the running session and in what the
 * sandbox's next runs start with. For a running sandbox the close is confirmed by reading its
 * routes again; a stopped one has no route to read, so the accepted update is the answer.
 */
export async function closeVercelPort(
  deps: VercelPortDeps,
  name: string,
  port: number,
): Promise<void> {
  const box = await deps.box(name);
  if (!box) return;
  const routes = await deps.within(box.setPorts([]), `Closing a port of ${name}`);
  if (box.status !== "running") return;
  const again = await deps.box(name);
  if (routes.some((r) => r.port === port) || again?.routes.some((r) => r.port === port)) {
    throw new Error(`Vercel still lists a public address for ${name}'s port ${port}`);
  }
}
