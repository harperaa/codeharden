import { HARDEN_PREVIEW_APP_HOME_ENV } from "@codeden/contracts";
import { mostSevere, type RiskAssessment } from "./assessment";
import {
  searchReachesHome as searchReachesHomeOnce,
  searchReaches as searchReachesOnce,
} from "./codeden-search";
import { type PathContext, samePath } from "./paths";
import {
  classifyGlob as classifyGlobOnce,
  classifyRead as classifyReadOnce,
  classifyWrite as classifyWriteOnce,
  type RiskContext,
} from "./targets";

/**
 * Inside a prod preview (`docs/codeharden-prod-preview.md`, "How it stays apart"): the app that
 * started the preview has a home of its own, with its install token, its runner lock and its
 * database, and the preview's own home is a folder inside it. The guard on the app's home
 * (`./codeden-home`) covers only the home a session is given, the preview's, so here every verdict
 * is also read a second time with the starting app's home in its place, and the more severe of the
 * two is kept. The first reading is the classifier's own, unchanged: this can only add asks.
 * Outside a preview (no `HARDEN_PREVIEW_APP_HOME_ENV`), it changes nothing.
 *
 * The variable is read from this process's environment (the runner's, which the preview's server
 * started), never from the agent's, which never has it (agents get no `CODEDEN_` variable). This
 * module is CodeHarden's: the classifier's entry points (`./risk`) and Claude's search tool
 * (`../claude/tools`) reach it through one line each.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** The starting app's home when this process belongs to a prod preview, else undefined. */
export function previewAppHome(env: Env = process.env): string | undefined {
  const home = env[HARDEN_PREVIEW_APP_HOME_ENV]?.trim();
  return home && /^(?:\/|[A-Za-z]:[\\/])/.test(home) ? home : undefined;
}

/** `ctx` with the starting app's home as the session's home, when there is another one to read. */
function appContext<C extends PathContext>(ctx: C, env: Env): C | undefined {
  const appHome = previewAppHome(env);
  if (!appHome) return undefined;
  if (ctx.codedenHome && samePath(ctx.codedenHome, appHome, ctx)) return undefined;
  return { ...ctx, codedenHome: appHome };
}

/**
 * `judge(ctx)`, and inside a prod preview also `judge` with the starting app's home as the
 * session's home: the more severe verdict, the first one on a tie.
 */
export function withPreviewGuard<C extends PathContext>(
  ctx: C,
  judge: (ctx: C) => RiskAssessment,
  env: Env = process.env,
): RiskAssessment {
  const verdict = judge(ctx);
  const app = appContext(ctx, env);
  return app ? mostSevere([verdict, judge(app)]) : verdict;
}

export { classifyFetch } from "./targets";

/** `./targets`' `classifyWrite`, read for the starting app's home too inside a preview. */
export function classifyWrite(target: string, ctx: RiskContext): RiskAssessment {
  return withPreviewGuard(ctx, (c) => classifyWriteOnce(target, c));
}

/** `./targets`' `classifyRead`, read for the starting app's home too inside a preview. */
export function classifyRead(target: string, ctx: RiskContext): RiskAssessment {
  return withPreviewGuard(ctx, (c) => classifyReadOnce(target, c));
}

/** `./targets`' `classifyGlob`, read for the starting app's home too inside a preview. */
export function classifyGlob(
  pattern: string,
  base: string | undefined,
  ctx: RiskContext,
): RiskAssessment {
  return withPreviewGuard(ctx, (c) => classifyGlobOnce(pattern, base, c));
}

/** `./codeden-search`'s `searchReaches`, for the starting app's home too inside a preview. */
export function searchReaches(
  roots: string[],
  names: string[],
  ctx: PathContext,
): string | undefined {
  const app = appContext(ctx, process.env);
  return searchReachesOnce(roots, names, ctx) ?? (app && searchReachesOnce(roots, names, app));
}

/** `./codeden-search`'s `searchReachesHome`, for the starting app's home too inside a preview. */
export function searchReachesHome(roots: string[], ctx: PathContext): string | undefined {
  const app = appContext(ctx, process.env);
  return searchReachesHomeOnce(roots, ctx) ?? (app && searchReachesHomeOnce(roots, app));
}
