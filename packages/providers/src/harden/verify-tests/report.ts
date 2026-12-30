import { isAbsolute, relative, sep } from "node:path";
import { VERIFICATION_LOCAL_FILES_MAX, VerificationLocalPath } from "@codeden/contracts";

/**
 * The failing test files in Vitest's JSON report (`--reporter=json`): each test file is one entry
 * of `testResults`, with its absolute `name` and a `status`. Returned relative to the checkout
 * (`dir`), forward slashes; a file outside it is left out. Null when the text isn't such a report,
 * or no file failed in it (the run failed elsewhere, before or around the tests): a retry then
 * runs the whole command again. Pure.
 */
export function failedFilesFromVitestJson(text: string, dir: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const results = (parsed as { testResults?: unknown })?.testResults;
  if (!Array.isArray(results)) return null;
  const failed: string[] = [];
  for (const entry of results) {
    const { name, status } = (entry ?? {}) as { name?: unknown; status?: unknown };
    if (typeof name !== "string" || status !== "failed") continue;
    const rel = isAbsolute(name) ? relative(dir, name) : name;
    const path = rel.split(sep).join("/");
    if (!VerificationLocalPath.safeParse(path).success) continue;
    if (!failed.includes(path)) failed.push(path);
  }
  if (failed.length === 0 || failed.length > VERIFICATION_LOCAL_FILES_MAX) return null;
  return failed;
}
