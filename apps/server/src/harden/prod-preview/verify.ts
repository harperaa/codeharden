import { readdirSync } from "node:fs";

/**
 * After a preview over a copied home answers: did the built code read the copy?
 * (`docs/codeharden-prod-preview.md`, "Database and state compatibility"). Upstream's settings
 * store sets a file it can't read aside as `settings.json.invalid-<time>` and starts from defaults;
 * the fork's Sandboxes store falls back to its defaults. Either way the preview runs, but not as
 * your setup: the answer is the reason to stop it, or null.
 */

/** Every leaf of `copied` that `answer` also has must be equal; a path that differs, or null. */
export function firstDifference(copied: unknown, answer: unknown, path = ""): string | null {
  if (copied === null || typeof copied !== "object" || Array.isArray(copied)) {
    return JSON.stringify(copied) === JSON.stringify(answer) ? null : path || "(root)";
  }
  if (answer === null || typeof answer !== "object" || Array.isArray(answer))
    return path || "(root)";
  for (const [key, value] of Object.entries(copied as Record<string, unknown>)) {
    if (!(key in (answer as Record<string, unknown>))) continue;
    const found = firstDifference(
      value,
      (answer as Record<string, unknown>)[key],
      path ? `${path}.${key}` : key,
    );
    if (found) return found;
  }
  return null;
}

export interface VerifyInput {
  home: string;
  base: string;
  token: string;
  /** The settings that were copied (`settings.json`), or undefined when there were none. */
  settings: unknown;
  /** The Sandboxes default that was copied, or undefined. */
  defaultBackend: string | undefined;
  fetch: typeof fetch;
}

const UNREAD = "This build couldn't read your copied settings";

export async function verifyCopy(input: VerifyInput): Promise<string | null> {
  try {
    if (readdirSync(input.home).some((name) => name.startsWith("settings.json.invalid-"))) {
      return `${UNREAD} (it set settings.json aside). Use an empty home, or update the branch.`;
    }
  } catch {
    return `${UNREAD}: its home can't be read.`;
  }
  const get = async (path: string) => {
    const res = await input.fetch(`${input.base}${path}`, {
      headers: { authorization: `Bearer ${input.token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return res.json() as Promise<unknown>;
  };
  try {
    if (input.settings !== undefined) {
      const diff = firstDifference(input.settings, await get("/api/settings"));
      if (diff)
        return `${UNREAD}: "${diff}" isn't what you have. Use an empty home, or update the branch.`;
    }
    if (input.defaultBackend !== undefined) {
      const view = (await get("/api/harden/sandboxes/settings")) as { defaultBackend?: unknown };
      if (view.defaultBackend !== input.defaultBackend) {
        return `${UNREAD}: its Sandboxes settings aren't yours. Use an empty home, or update the branch.`;
      }
    }
  } catch (error) {
    return `${UNREAD}: ${error instanceof Error ? error.message : String(error)}.`;
  }
  return null;
}
