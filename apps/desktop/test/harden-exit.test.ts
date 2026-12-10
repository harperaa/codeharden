import { type ChildProcess, spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { HARDEN_WATCHDOG_SCRIPT } from "../src/main/harden-exit";

const children: ChildProcess[] = [];
const strays: number[] = [];

type Then = "close-and-hang" | "cancel-and-hang" | "exit";

/**
 * A stand-in for the app: it arms its own watchdog (as `armQuitWatchdog` does), prints the
 * watchdog's pid, then after 100 ms either closes its end of the pipe and keeps running (what
 * Electron's Node teardown does before a native shutdown that hangs), cancels it and keeps
 * running, or exits.
 */
function app(then: Then, ms: number): { app: ChildProcess; dogPid: Promise<number> } {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `const { spawn } = require("node:child_process");
       const dog = spawn(process.execPath, ["-e", process.env.SCRIPT, String(process.pid), process.env.MS], {
         detached: true, stdio: ["pipe", "ignore", "ignore"] });
       dog.unref();
       process.stdout.write(dog.pid + "\\n");
       setTimeout(() => {
         if (process.env.THEN === "exit") process.exit(0);
         if (process.env.THEN === "cancel-and-hang") dog.stdin.end("cancel\\n");
         else dog.stdin.destroy();
         setInterval(() => {}, 1000);
       }, 100);`,
    ],
    {
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, SCRIPT: HARDEN_WATCHDOG_SCRIPT, MS: String(ms), THEN: then },
    },
  );
  children.push(child);
  const dogPid = new Promise<number>((resolve) => {
    child.stdout?.once("data", (data) => {
      const pid = Number(String(data).trim());
      strays.push(pid);
      resolve(pid);
    });
  });
  return { app: child, dogPid };
}

const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number, withinMs: number): Promise<boolean> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    if (!running(pid)) return true;
    await sleep(50);
  }
  return !running(pid);
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

describe.skipIf(process.platform === "win32")("the fork's quit watchdog", () => {
  it("ends an app whose pipe closed but which never exits (issue #79)", async () => {
    const { app: stuck } = app("close-and-hang", 500);
    const ended = await Promise.race([
      exited(stuck).then(() => true),
      sleep(5_000).then(() => false),
    ]);
    expect(ended).toBe(true);
    expect(stuck.signalCode).toBe("SIGKILL");
  }, 15_000);

  it("stands down without killing anything when the app cancels it", async () => {
    const { app: installing, dogPid } = app("cancel-and-hang", 1_000);
    expect(await gone(await dogPid, 3_000)).toBe(true);
    await sleep(500);
    expect(installing.exitCode).toBeNull();
    expect(installing.signalCode).toBeNull();
  }, 15_000);

  it("stands down soon after the app exits, well before its time is up", async () => {
    const { app: quitting, dogPid } = app("exit", 10_000);
    const pid = await dogPid;
    await exited(quitting);
    expect(await gone(pid, 3_000)).toBe(true);
  }, 15_000);

  it("never kills a process that is not its parent, such as one that reused the pid", async () => {
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    children.push(other);
    const dog = spawn(process.execPath, ["-e", HARDEN_WATCHDOG_SCRIPT, String(other.pid), "300"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    children.push(dog);
    await exited(dog);
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();
  }, 15_000);
});
