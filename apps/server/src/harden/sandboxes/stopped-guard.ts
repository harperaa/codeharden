import type { MiddlewareHandler } from "hono";
import { ServiceError } from "../../services/errors";
import { hardenLifecycleOf } from "./hooks";

/**
 * The session panels that ask the session's runner and don't wake a stopped sandbox: a file's
 * content, git, the diff, checkpoints and restore, and the browser panel. Polled or opened in
 * passing, they must not keep a paid sandbox running (the files list wakes it on purpose).
 */
const PANELS = /\/sessions\/[^/]+\/(files\/content|diff|checkpoints|restore|git\/|browser\/)/;

/**
 * `/api/sessions/:id/*` (one `.use` in `routes/api.ts`): a panel of a session whose cloud
 * sandbox the lifecycle stopped gets a clear 409 `sandbox_stopped` with what to do, which the
 * panels show as their message, instead of the runner's connection error. Everything else, and
 * every session that isn't in a stopped cloud sandbox, passes untouched.
 */
export function hardenStoppedSandboxGuard(services: { sandboxes: unknown }): MiddlewareHandler {
  return async (c, next) => {
    const id = c.req.param("id");
    if (id && PANELS.test(c.req.path)) {
      const reason = hardenLifecycleOf(services.sandboxes)?.stoppedReason(id) ?? null;
      if (reason) throw new ServiceError(409, "sandbox_stopped", reason);
    }
    await next();
  };
}
