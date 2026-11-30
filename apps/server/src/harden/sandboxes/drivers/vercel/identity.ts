import type { VercelSandbox } from "./port";

/**
 * Give commits in a new sandbox the person's git name and email (C7's report: upstream does the
 * same for Docker containers), in the sandbox user's own `~/.gitconfig`, which beats the image's
 * system-wide "CodeHarden" identity. `git config --global user.<key> <value>`, no shell; a value
 * the person doesn't have set is left to the image's.
 */
export async function setGitIdentity(
  box: VercelSandbox,
  identity: { name: string | null; email: string | null } | undefined,
): Promise<void> {
  for (const key of ["name", "email"] as const) {
    const value = identity?.[key]?.trim();
    if (!value) continue;
    const cmd = await box.runCommand({
      cmd: "git",
      args: ["config", "--global", `user.${key}`, value],
    });
    const { exitCode } = await cmd.wait(AbortSignal.timeout(30_000));
    if (exitCode !== 0) throw new Error(`git config user.${key} exited ${exitCode}`);
  }
}
