import { execFile } from "node:child_process";

/** A git identity: the name and email commits carry. Not secrets. */
export interface GitIdentity {
  name: string | null;
  email: string | null;
}

/**
 * The person's git name and email on this computer (`git config --get user.name` / `user.email`,
 * no shell), for commits made in a cloud sandbox, as upstream gives Docker containers (C7's
 * report). Read at each sandbox's making; none when git or the values are missing.
 */
export async function hostGitIdentity(): Promise<GitIdentity> {
  const read = (key: string) =>
    new Promise<string | null>((resolve) => {
      execFile("git", ["config", "--get", key], { timeout: 5_000 }, (error, stdout) => {
        const value = error ? "" : String(stdout).trim();
        resolve(value ? value.slice(0, 200) : null);
      });
    });
  return { name: await read("user.name"), email: await read("user.email") };
}

/** Tests: where identities come from (null: this computer's git). */
export const gitIdentitySeam: { read: (() => Promise<GitIdentity>) | null } = { read: null };

export function readGitIdentity(): Promise<GitIdentity> {
  return (gitIdentitySeam.read ?? hostGitIdentity)().catch(() => ({ name: null, email: null }));
}
