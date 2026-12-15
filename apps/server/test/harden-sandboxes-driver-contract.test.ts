import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudExecutionBackend } from "../src/harden/sandboxes/backend";
import {
  DEFAULT_FAKE_CAPABILITIES,
  FAKE_SANDBOX_TOKEN,
  FakeSandboxCloud,
  FakeSandboxDriver,
} from "../src/harden/sandboxes/drivers/fake";
import { driverContract } from "./support/driver-contract";

/**
 * Review M6: the scripted driver passes the contract every driver must (`support/driver-
 * contract.ts`), including when its own `list` is made careless and returns other installs'
 * sandboxes: the generic layer's install filter holds. Each real driver adds a file like this.
 */

driverContract("the scripted driver", async () => {
  const root = mkdtempSync(join(tmpdir(), "harden-driver-contract-"));
  const cloud = new FakeSandboxCloud();
  const secret = "contract-secret-value-1234";
  const installId = "install-under-test";
  const driver = new FakeSandboxDriver(root, {
    cloud,
    installId,
    env: { secret: async (key) => (key === FAKE_SANDBOX_TOKEN ? secret : null) },
  });
  const backend = new CloudExecutionBackend(driver, { fake: true, installId });
  let n = 0;
  return {
    backend,
    installId,
    secret,
    async make(labels) {
      n += 1;
      const { name } = await driver.create({
        recordId: `rec-${n}`,
        sessionId: `s-${n}`,
        projectId: "p-1",
        image: "fake-runner:0",
        size: DEFAULT_FAKE_CAPABILITIES.sizes[0] as (typeof DEFAULT_FAKE_CAPABILITIES.sizes)[0],
        region: null,
        labels,
        fake: true,
      });
      return name;
    },
    careless(on) {
      cloud.listEveryInstall = on;
    },
    hang(method) {
      cloud.hangs.push(method);
    },
    async cleanup() {
      await cloud.reset();
      rmSync(root, { recursive: true, force: true });
    },
  };
});
