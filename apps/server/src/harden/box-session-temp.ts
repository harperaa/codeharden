import { HARDEN_SESSION_TEMP_MARKER, HARDEN_SESSION_TEMP_NAME } from "@codeden/contracts";

/**
 * CodeHarden: an Upstash Box backup leaves out the temp folder the runner made for the session
 * (#235), as a worktree's cleanup does. Without this the runner's own `.tmp/` is an ignored folder,
 * and every backup is refused for it (`execution/box-git.ts`, which puts this in its scripts).
 *
 * `harden_skip`, run at the checkout's root, prints the folder to leave out: `.tmp` when it is a
 * real folder that carries the runner's marker and git tracks nothing in it, otherwise `.git`,
 * which the scripts leave out anyway. Every other ignored file still refuses the backup.
 */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export const HARDEN_BOX_SKIP = `
harden_skip() {
  dir=${quoted(HARDEN_SESSION_TEMP_NAME)}
  if test -d "$dir" && test ! -L "$dir" && test -f "$dir/.gitignore" && test ! -L "$dir/.gitignore" &&
    printf %s ${quoted(HARDEN_SESSION_TEMP_MARKER)} | cmp -s - "$dir/.gitignore" &&
    tracked=$(git ls-files -- "$dir") && test -z "$tracked"
  then echo "$dir"; else echo .git; fi
}
`;
