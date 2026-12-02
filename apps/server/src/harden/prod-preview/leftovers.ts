import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readPlainJson } from "../../services/harden/plain-file";
import {
  dataDir,
  livePid,
  PREVIEW_FILE_MAX_BYTES,
  previewRootRefusal,
  previewToken,
  prodPreviewRoot,
  readHomeNote,
  removeHome,
  removeLeftAside,
} from "./home";

/**
 * What an app that crashed or was forced to quit left behind (`docs/codeharden-prod-preview.md`,
 * "Crash and cleanup"). A preview's own watchdog shuts it down within seconds of its app going
 * away; this is the net under it, run once when the app starts. For each folder in the previews'
 * root: a server still answering is asked to shut down with its own install token (read from its
 * home, which only previews of this app use); a home that had your credentials is removed; any
 * other home is kept, and the session's strip offers it for reuse or removal.
 */
export async function sweepLeftovers(deps: {
  appHome: string;
  alive: (pid: number) => boolean;
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** How long a leftover gets to end after it was asked to (default 10 s). */
  waitMs?: number;
  log?: (message: string) => void;
  /**
   * Whether a copy of your setup may be made in this version
   * (`HARDEN_PROD_PREVIEW_COPY_AVAILABLE`). When it may not, a home kept from an earlier copy is
   * removed too, like one that had your credentials: it is never reused.
   */
  copyAvailable?: boolean;
}): Promise<{ stopped: number; removed: number }> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  /** Its server and its runner, if either still runs from this home. */
  const running = (home: string) =>
    livePid(join(home, "server.json"), deps.alive) ??
    livePid(join(home, "runner", "runner.json"), deps.alive);
  /** Wait until nothing runs from `home` any more; whether it got there. */
  const ended = async (home: string) => {
    const waitMs = deps.waitMs ?? 10_000;
    for (let waited = 0; running(home) !== null && waited < waitMs; waited += 250) {
      await sleep(250);
    }
    return running(home) === null;
  };
  const root = prodPreviewRoot(deps.appHome);
  // A link (or anything but a folder) in the root's place is never followed.
  const rootRefusal = previewRootRefusal(deps.appHome);
  if (rootRefusal) {
    deps.log?.(`prod preview: ${rootRefusal}`);
    return { stopped: 0, removed: 0 };
  }
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^[A-Za-z0-9_-]+$/.test(e.name))
      .map((e) => e.name);
  } catch {
    return { stopped: 0, removed: 0 };
  }
  let stopped = 0;
  let removed = 0;
  for (const name of names) {
    const dir = join(root, name);
    const home = dataDir(dir);
    if (livePid(join(home, "server.json"), deps.alive)) {
      try {
        // Written by the built branch's code: read only as small plain files.
        const lock = readPlainJson(join(home, "server.json"), PREVIEW_FILE_MAX_BYTES) as {
          port?: unknown;
        } | null;
        const token = previewToken(home);
        if (typeof lock?.port === "number" && token) {
          await deps.fetch(`http://127.0.0.1:${lock.port}/api/shutdown`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ stopRunner: true }),
            signal: AbortSignal.timeout(3_000),
          });
          stopped++;
        }
      } catch (error) {
        deps.log?.(
          `prod preview: a leftover in ${name} couldn't be asked to stop: ${String(error)}`,
        );
      }
    }
    const note = readHomeNote(dir);
    if (note?.credentials || (note?.mode === "copy" && deps.copyAvailable === false)) {
      // Never from under a process that still uses it: its token is what asks it to stop again.
      if (!(await ended(home))) {
        deps.log?.(`prod preview: ${name} still runs; its home is kept until it has stopped`);
        continue;
      }
      try {
        await removeHome(dir);
        removed++;
      } catch (error) {
        deps.log?.(`prod preview: ${name} couldn't be removed: ${String(error)}`);
      }
    }
    // A build folder an earlier removal moved aside and didn't finish deleting. One that can't
    // be deleted is logged and left; the sweep goes on to the next preview.
    await removeLeftAside(dir, deps.log);
  }
  // A preview's folder an earlier removal moved aside and didn't finish deleting.
  await removeLeftAside(root, deps.log);
  return { stopped, removed };
}
