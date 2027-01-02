import type { ReadOnlyShell } from "../policy/harden-read-only-split";

/**
 * CodeHarden: which shell the ACP read-only allowlist assumes. Upstream (and OpenCode) treat an
 * ACP agent's shell as unknown (`any`), so a quoted `|` is refused: on Windows a `.cmd` or
 * `.bat` may strip the quotes and run the rest as a new command. Cursor and Antigravity CLI on
 * macOS and Linux run commands in a POSIX shell, where quotes hold, so a manager's
 * `gh pr view --jq '.title | ascii_upcase'` is a read. On Windows the shell stays unknown.
 */
export function hardenAcpReadOnlyShell(
  platform: NodeJS.Platform = process.platform,
): ReadOnlyShell {
  return platform === "win32" ? "any" : "posix";
}
