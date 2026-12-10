import { ProjectExecutionBackend } from "./execution";

/**
 * The fork's field on upstream's `StartSessionRequest` (`docs/codeharden-cloud-sandboxes.md`
 * §8.1), spread into it by one line in `api.ts`. In a file of its own, importing only
 * `execution.ts`, so `api.ts` and the Sandboxes page's API never import each other.
 */
export const HARDEN_START_SESSION_FIELDS = {
  /**
   * Where this one session runs: this computer, Docker or a cloud backend, in place of its
   * project's `execution.backend` (the "Runs on" picker). The server checks it as it checks the
   * project's own backend (the backend is on, set up and reachable, the project is on GitHub, the
   * provider can run there) and refuses anything but `local` for the orchestrator and PMs, which
   * run on this computer. Omitted: the session follows its project.
   */
  hardenPlacement: ProjectExecutionBackend.optional(),
};
