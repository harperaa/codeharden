import {
  hardenSignInSpec,
  isCloudBackendId,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";

/**
 * Whether the fork delivers a session's provider sign-in to its runner itself (`ProviderSignIn`,
 * over the link, before the session opens): in every cloud sandbox, and in Docker for a provider
 * the sign-in table knows (the wrapper's `place` checks it is signed in).
 */
export function forkDeliversSignIn(
  record: Pick<RunnerRecord, "backend"> | undefined,
  provider: string,
): boolean {
  if (!record) return false;
  if (isCloudBackendId(record.backend)) return true;
  return record.backend === "docker" && !!hardenSignInSpec(provider);
}

/**
 * Upstream's launcher (from 0.8) opens a session on a runner that clones its workspace only with a
 * credential of its own (a delegated key from the server's environment, or a Box device sign-in),
 * and refuses it otherwise. For a session whose sign-in the fork delivers (`forkDeliversSignIn`)
 * it asks this first and, on yes, opens the session as it did before: with no extra environment.
 * One call site, in the launcher's `credentials`. `sandboxes` is the launcher's: the fork's
 * wrapper answers, anything else is no.
 */
export function hardenSignInDelivered(sandboxes: unknown, session: Session): boolean {
  const ask = (sandboxes as { hardenDeliversSignIn?: unknown } | null | undefined)
    ?.hardenDeliversSignIn;
  return typeof ask === "function" && ask.call(sandboxes, session) === true;
}
