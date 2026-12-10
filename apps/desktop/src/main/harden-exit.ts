import { spawn } from "node:child_process";

export { forceExit } from "./exit";

/** What `cancel` writes to the watchdog: anything read on its stdin stands it down. */
const CANCEL = "cancel\n";

/**
 * The quit watchdog's script (run as Node.js), arguments `<pid> <ms>`: kill `pid`, the app
 * that started it, after `ms`, unless the app cancels it first or has exited.
 *
 * The app's end of the stdin pipe closing does not mean the app has exited. Electron closes it
 * when it tears down the app's Node environment, before the native shutdown that follows;
 * when that shutdown then hangs (the x64 build under Rosetta, issue #79), a watchdog that
 * took the closed pipe as the exit stood down and the app stayed running. So only bytes on
 * the pipe (an explicit cancel) stand it down at once. After the pipe closes it waits for the
 * app to be gone: the app is this process's parent, and on macOS and Linux an orphan gets a
 * new parent, so `ppid === pid` says the app still runs and never matches a process that
 * reuses the pid. Windows keeps no such link, so there a closed pipe still stands it down.
 */
export const HARDEN_WATCHDOG_SCRIPT = `
const [pid, ms] = process.argv.slice(-2).map(Number);
const appRunning = () => process.ppid === pid;
setTimeout(() => {
  if (appRunning()) { try { process.kill(pid, "SIGKILL"); } catch {} }
  process.exit(0);
}, ms);
let closed = false;
const onClose = () => {
  if (closed) return;
  closed = true;
  if (process.platform === "win32") process.exit(0);
  setInterval(() => { if (!appRunning()) process.exit(0); }, 250);
};
process.stdin.on("data", () => process.exit(0)).on("end", onClose).on("error", onClose).resume();
`;

/**
 * Start a separate process that ends this one after `ms` if it hasn't exited by then. Unlike a
 * timer in this process, it still works when the main thread is stuck in native shutdown code,
 * including after Electron has closed this process's handles. `cancel` stops it (e.g. before
 * installing an update).
 */
export function armQuitWatchdog(ms: number, log: (message: string) => void): { cancel(): void } {
  try {
    const child = spawn(
      process.execPath,
      ["-e", HARDEN_WATCHDOG_SCRIPT, String(process.pid), String(ms)],
      {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    child.on("error", (error) => log(`app: quit watchdog: ${String(error)}`));
    child.stdin?.on("error", () => {});
    child.unref();
    return { cancel: () => child.stdin?.end(CANCEL) };
  } catch (error) {
    log(`app: quit watchdog: ${String(error)}`);
    return { cancel: () => {} };
  }
}
