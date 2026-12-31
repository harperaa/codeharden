/**
 * The standard streams and sinks as files (§11.2). This module is CodeHarden's: `../policy/risk`
 * asks it in one line.
 *
 * Output sent to one of them is shown or dropped, and no file is written, so it is never a write
 * outside the worktree: as a redirect's target (`DISCARD` in `../policy/command-words`), or as the
 * file a command is told to write its output to (`git diff --output=/dev/stdout`, `tee /dev/stderr`,
 * `dd of=/dev/null`). Any other path in `/dev` is a device. A command that changes the path itself
 * (`rm`, `mv`, `ln`, `chmod`) keeps its verdict.
 */
const STREAM = /^\/dev\/(?:null|stdout|stderr|tty|fd\/[12])$/;

/** Commands whose named outputs are only written to, beside those `../policy/write-tools` clears. */
const WRITES_OUTPUT = new Set(["git", "tee", "dd", "openssl"]);

/** True when `target` is a standard stream or sink. */
export const isStream = (target: string): boolean => STREAM.test(target);

/** True when `bin` only sends its output to `target`, a standard stream or sink. */
export const outputsToStream = (bin: string, target: string): boolean =>
  WRITES_OUTPUT.has(bin) && isStream(target);
