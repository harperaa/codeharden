import { HARDEN_PREVIEW_PARENT_ENV } from "@codeden/contracts";
import { startedAt } from "@codeden/providers";
import { processAlive } from "./home";

/** How often a preview looks for the app that started it. */
const EVERY_MS = 5_000;

export interface WatchdogDeps {
  alive: (pid: number) => boolean;
  started: (pid: number) => string | null;
  every: (fn: () => void, ms: number) => { unref?: () => void };
  exit: () => void;
}

const system: WatchdogDeps = {
  alive: processAlive,
  started: startedAt,
  every: (fn, ms) => setInterval(fn, ms),
  exit: () => process.exit(0),
};

/**
 * In a server started as a prod preview (`CODEHARDEN_PREVIEW_PARENT` names the app that started
 * it): watch that app, and when it is gone (or its process id now names another process), shut
 * this server and its runner down and exit. Any other server: nothing. Returns whether it watches.
 */
export function hardenPreviewWatchdog(
  close: () => Promise<void>,
  env: NodeJS.ProcessEnv = process.env,
  deps: WatchdogDeps = system,
): boolean {
  const raw = env[HARDEN_PREVIEW_PARENT_ENV];
  if (!raw || !/^\d+$/.test(raw)) return false;
  const pid = Number(raw);
  const seen = deps.started(pid);
  let ending = false;
  const check = () => {
    if (ending) return;
    const gone = !deps.alive(pid) || (seen !== null && deps.started(pid) !== seen);
    if (!gone) return;
    ending = true;
    void close().finally(() => deps.exit());
  };
  deps.every(check, EVERY_MS).unref?.();
  check();
  return true;
}
