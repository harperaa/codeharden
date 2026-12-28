import type { MiddlewareHandler } from "hono";
import { ServiceError } from "../../services/errors";
import { hardenAssertWritable, hardenLifecycleOf } from "./hooks";

/**
 * The session panels that ask the session's runner and don't wake a stopped sandbox: a file's
 * content, git, the diff, checkpoints and restore, and the browser panel. Polled or opened in
 * passing, they must not keep a paid sandbox running (the files list wakes it on purpose).
 */
const PANELS = /\/sessions\/[^/]+\/(files\/content|diff|checkpoints|restore|git\/|browser\/)/;

/**
 * The session routes that change its workspace, its git or what runs for it: a restore (the
 * workbench's discard), the workbench's commit and push, a message, a steer, an answer, a
 * compaction, a queued message sent now or edited, a fork, a review (a new session on the
 * session's own runner and work, the fixes' verification, N8), upstream's handoff (which carries the
 * session's text on), an unarchive, and the browser panel's actions. A session that continues
 * elsewhere (C10) is read-only, and one a security notice holds (F1) takes none of them (final
 * review, minor 15; the fixes' review, minor 10b).
 */
const WRITES =
  /\/sessions\/[^/]+\/(restore|git\/(commit|push)|messages|steer|respond|compact|fork|review|handoff|unarchive|queue\/[^/]+|browser\/(open|close|tabs|navigate|history|dev-server))(\/|$)/;

/** The session itself (`PATCH /sessions/:id`: its model, effort, autonomy and plan mode). */
const SESSION = /\/sessions\/[^/]+\/?$/;

/**
 * `/api/sessions/:id/*` (one `.use` in `routes/api.ts`): a panel of a session whose cloud
 * sandbox the lifecycle stopped gets a clear 409 `sandbox_stopped` with what to do, which the
 * panels show as their message, instead of the runner's connection error; and a write to a
 * session that continues elsewhere, or is being handed over, gets 409 `handed_off` (or
 * `handing_over`). Everything else, and every other session, passes untouched.
 */
export function hardenStoppedSandboxGuard(services: { sandboxes: unknown }): MiddlewareHandler {
  return async (c, next) => {
    const id = c.req.param("id");
    const write = WRITES.test(c.req.path) || (c.req.method === "PATCH" && SESSION.test(c.req.path));
    // A delete (a queued message taken back, a tab closed) only takes something away.
    const reads = c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "DELETE";
    if (id && !reads && write) {
      hardenAssertWritable(services.sandboxes, id);
    }
    if (id && PANELS.test(c.req.path)) {
      const reason = hardenLifecycleOf(services.sandboxes)?.stoppedReason(id) ?? null;
      if (reason) throw new ServiceError(409, "sandbox_stopped", reason);
    }
    await next();
  };
}
