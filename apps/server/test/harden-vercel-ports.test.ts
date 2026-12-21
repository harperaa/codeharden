import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRunnerSnapshot } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { type DeadlineTimer, deadlineDriver } from "../src/harden/sandboxes/driver-deadline";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import { FakeVercel } from "./support/fake-vercel";

/**
 * Cloud sandboxes phase C9 on the Vercel driver, over the scripted SDK: a public port is opened
 * with `update({ ports })` (the full list: the gate's port alone), its address is Vercel's
 * `https://….vercel.run`, a close is confirmed by reading the routes again, the network policy is
 * never touched, a stopped sandbox is never resumed for it, and the token is in no call.
 */

const TOKEN = "vcp_FAKE-c9-token-9a8b7c6d-NOT-A-REAL-TOKEN";
const INSTALL = "install-c9";

let dir: string;
let fake: FakeVercel;
let driver: VercelSandboxDriver;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-vercel-ports-"));
  fake = new FakeVercel(join(dir, "cloud"));
  const book: CloudRunnerSnapshot[] = [];
  const secrets: Record<string, string> = {
    "harden.vercel.token": TOKEN,
    "harden.vercel.team-id": "team_test",
    "harden.vercel.project-id": "prj_test",
  };
  driver = new VercelSandboxDriver({
    root: join(dir, "driver"),
    env: { secret: async (key) => secrets[key] ?? null },
    installId: INSTALL,
    clients: fake.clients,
    snapshots: () => ({ list: () => book, set: () => undefined }),
    sleep: async () => undefined,
  });
});
afterEach(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

async function made(): Promise<string> {
  const { name } = await driver.create({
    recordId: `rec${Math.random().toString(36).slice(2, 8)}`,
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectId: "proj-1",
    image: "snap_runner",
    size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU · 2 GB" },
    region: null,
    labels: { [SANDBOX_LABELS.install]: INSTALL },
  });
  fake.calls.length = 0;
  return name;
}

const ops = () => fake.calls.map((c) => c.op);

describe("public ports on Vercel", () => {
  it("are offered as a capability, listening on the VM's address", () => {
    expect(driver.capabilities().publicPorts.max).toBe(15);
    expect(driver.publicListen).toBe("all");
    const wrapped = new CloudExecutionBackend(driver, { fake: true, installId: INSTALL }).driver;
    expect(wrapped.publicListen).toBe("all");
    expect(typeof wrapped.openPort).toBe("function");
  });

  it("opens only the given port, at its vercel.run address, without touching the policy", async () => {
    const name = await made();
    const { url } = await driver.openPort(name, 41234);
    expect(url).toBe(`https://${name}-41234.vercel.run`);
    expect(fake.boxes.get(name)?.ports).toEqual([41234]);
    expect(ops()).not.toContain("updatePolicy");
    expect(fake.calls.find((c) => c.op === "setPorts")?.args).toBe(
      JSON.stringify({ name, ports: [41234] }),
    );
    expect(JSON.stringify(fake.calls)).not.toContain(TOKEN);
  });

  it("closes it and confirms by reading the routes again", async () => {
    const name = await made();
    await driver.openPort(name, 41234);
    await driver.closePort(name, 41234);
    expect(fake.boxes.get(name)?.ports).toEqual([]);
    expect(ops().filter((op) => op === "get").length).toBeGreaterThanOrEqual(2);
  });

  it("throws when Vercel still routes the port after a close (the caller fails closed)", async () => {
    const name = await made();
    await driver.openPort(name, 41234);
    fake.routesStick = true;
    await expect(driver.closePort(name, 41234)).rejects.toThrow(/still lists a public address/);
    fake.failSetPorts = new Error("Internal Server Error");
    await expect(driver.closePort(name, 41234)).rejects.toThrow(/Internal Server Error/);
  });

  it("never opens on a stopped sandbox nor resumes one to close", async () => {
    const name = await made();
    await driver.openPort(name, 41234);
    await driver.stop(name);
    fake.calls.length = 0;
    await expect(driver.openPort(name, 41235)).rejects.toThrow(/isn't running/);
    // A stopped sandbox has no route to read: the accepted update is the answer.
    await driver.closePort(name, 41234);
    expect(fake.boxes.get(name)?.ports).toEqual([]);
    expect(ops()).not.toContain("resume");
    expect(fake.boxes.get(name)?.status).toBe("stopped");
    // A sandbox that is gone has nothing left to close.
    await driver.remove(name);
    await expect(driver.closePort(name, 41234)).resolves.toBeUndefined();
  });

  it("keeps its deadline in the generic layer", async () => {
    const pending: Array<() => void> = [];
    const timer: DeadlineTimer = {
      set: (fire) => {
        pending.push(fire);
        return pending.length - 1;
      },
      clear: () => undefined,
    };
    // The same driver, whose close never answers (a half-open connection).
    const never = Object.assign(Object.create(driver) as VercelSandboxDriver, {
      closePort: () => new Promise<void>(() => undefined),
    });
    const hung = deadlineDriver(never, timer);
    const closing = hung.closePort?.("ch-x", 1);
    pending[0]?.();
    await expect(closing).rejects.toThrow(/didn't answer closePort/);
  });
});
