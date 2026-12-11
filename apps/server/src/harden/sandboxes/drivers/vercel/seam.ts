import type { RunnerBundleLookup } from "../../runner-bundle";
import type { VercelClientFactory } from "./port";
import type { runnerRecipe } from "./recipe";

/**
 * How tests and the live check reach the Vercel driver the server makes (like the scripted
 * backend's `fakeSandboxCloud`): with the Fake provider on, the Vercel backend is loaded only when
 * `load` is set; `clients` replaces the real SDK (a scripted client, no network), and `sleep` and
 * `recipe` keep a test off real timers and the built bundle, and `bundle` stands for the runner
 * bundle's lookup (a build without one). In the app every field stays unset.
 */
export const vercelDriverSeam: {
  load: boolean;
  clients: VercelClientFactory | null;
  sleep: ((ms: number) => Promise<void>) | null;
  recipe: (() => ReturnType<typeof runnerRecipe>) | null;
  bundle: (() => RunnerBundleLookup) | null;
  now: (() => number) | null;
} = { load: false, clients: null, sleep: null, recipe: null, bundle: null, now: null };

/** Back to the app's own: the real SDK, real time, the built bundle. */
export function resetVercelDriverSeam(): void {
  Object.assign(vercelDriverSeam, {
    load: false,
    clients: null,
    sleep: null,
    recipe: null,
    bundle: null,
    now: null,
  });
}
