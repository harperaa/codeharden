import type { AppServices } from "../../services/container";
import { errorMessage } from "../../services/errors";
import type { PreflightRequest, PreflightResult } from "./preflight";
import { verificationOf } from "./routes";

/**
 * Call site 7 (`docs/codeharden-verification-design.md` §5): `create_pull_request` asks this before
 * `services.github.createPullRequest`. `answer`: the tool returns it and commits, pushes and opens
 * nothing; `line`: it opens as usual and adds the line. Anything that goes wrong here opens as
 * usual: preflight never refuses on its own error.
 */
export async function hardenPreflight(
  services: AppServices,
  sessionId: string,
  input: PreflightRequest,
): Promise<PreflightResult> {
  try {
    return await verificationOf(services).preflight(sessionId, input);
  } catch (error) {
    console.warn(`[codeharden] verification: preflight: ${errorMessage(error)}`);
    return { line: null };
  }
}
