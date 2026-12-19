import { homedir } from "node:os";
import type { RunnerBackendId } from "@codeden/contracts";
import type { HardenRunnerOptions } from "./sandbox";

/**
 * The fork's options for a runner process (one call site in `main.ts`): a runner started as a
 * sandbox's (`--backend` other than `local`) writes the install-script settings into its user's
 * home there and sets their variables in its own environment, from the start (§9.6). A runner on
 * this computer is given none, so it never changes the person's own npm, pnpm or Yarn settings.
 */
export function hardenMainOptions(backend: RunnerBackendId): HardenRunnerOptions {
  return backend === "local" ? {} : { hardenUserHome: homedir(), hardenProcessEnv: true };
}
