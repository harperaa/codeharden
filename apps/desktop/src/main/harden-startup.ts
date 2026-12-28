import { cpus } from "node:os";

/**
 * How long the server the app starts may take to report readiness when the x64 build runs
 * under Rosetta on Apple silicon. Its first start translates Electron's framework and parses
 * the server bundle without native code, which takes minutes, not the 60 s a native start
 * gets (seen on the release's macOS runner: the x64 build was ended mid-start at 60 s while
 * the arm64 build started in 9 s).
 */
export const HARDEN_TRANSLATED_STARTUP_TIMEOUT_MS = 300_000;

export interface StartupHost {
  platform: NodeJS.Platform;
  arch: string;
  /**
   * The first CPU's model as the OS reports it: `Intel(R) Core(TM) ...` on an Intel Mac; on
   * Apple silicon `Apple M1` or, to a translated process, `VirtualApple @ 2.50GHz`.
   */
  cpuModel: string;
}

/**
 * The server's startup deadline for this host: the longer one when an x64 build runs on an
 * Apple CPU (Rosetta), otherwise undefined, which keeps `ServerProcess`'s own default.
 */
export function hardenServerStartupTimeoutMs(
  host: StartupHost = currentHost(),
): number | undefined {
  const translated =
    host.platform === "darwin" && host.arch === "x64" && /Apple/.test(host.cpuModel);
  return translated ? HARDEN_TRANSLATED_STARTUP_TIMEOUT_MS : undefined;
}

function currentHost(): StartupHost {
  return { platform: process.platform, arch: process.arch, cpuModel: cpus()[0]?.model ?? "" };
}
