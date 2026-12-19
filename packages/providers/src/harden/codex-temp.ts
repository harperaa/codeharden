import type { SessionOptions } from "@codeden/contracts";
import { codexConfigOverrides, codexSandboxPolicy } from "../codex/config";
import type { JsonValue } from "../codex/protocol/serde_json/JsonValue";
import type { SandboxPolicy } from "../codex/protocol/v2";
import { osTempRoots } from "../policy/paths";
import { sessionTempContext } from "./session-temp";

/**
 * Codex's own sandbox for a session with a temp folder of its own (#235). This module is
 * CodeHarden's; `codex/session.ts` asks it in one line where it asked `codexSandboxPolicy` and
 * `codexConfigOverrides`.
 *
 * Under Auto and Full, Codex runs a command in its workspace-write sandbox without asking anyone,
 * and upstream's sandbox may write the system temp folders (`/tmp`, the runner's temp folders and
 * `$TMPDIR`). With a temp folder of its own (`./session-temp`), the session's sandbox may write
 * that folder instead (`$TMPDIR` now names it) and not `/tmp` or the system's. A command that
 * writes there is stopped by the sandbox, and the escalation Codex asks for goes through the
 * classifier, which asks about a write outside the worktree, as for every other provider.
 */

/** The temp folders Codex's sandbox may write: the session's own, or upstream's. */
function tempRoots(opts: Pick<SessionOptions, "hardenTempDir">): readonly string[] {
  return sessionTempContext(opts).sessionTemp ?? osTempRoots();
}

/** `codexSandboxPolicy`, with the session's own temp folder in place of the system's. */
export function hardenCodexSandbox(opts: SessionOptions): SandboxPolicy {
  const policy = codexSandboxPolicy(opts, tempRoots(opts));
  if (policy.type !== "workspaceWrite" || !opts.hardenTempDir) return policy;
  return { ...policy, excludeSlashTmp: true };
}

/** `codexConfigOverrides`, with the session's own temp folder in place of the system's. */
export function hardenCodexConfig(opts: SessionOptions): Record<string, JsonValue> {
  const config = codexConfigOverrides(opts, tempRoots(opts));
  if (opts.hardenTempDir) config["sandbox_workspace_write.exclude_slash_tmp"] = true;
  return config;
}
