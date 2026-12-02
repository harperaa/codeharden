import type {
  CloudBackendId,
  CloudBackendStatus,
  HardenSandboxBackendState,
  HardenSandboxBackendStatus,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import type { HardenSandboxesConfig } from "./config";

/** Where to turn a backend on and set its credentials. */
const ON_THE_PAGE = "Settings › Sandboxes";

/** How a last check's status reads on the page. */
function stateOf(status: CloudBackendStatus): HardenSandboxBackendState {
  if (status.code === "turned_off") return "off";
  if (status.code === "not_configured") return "not_set_up";
  if (status.available) return "available";
  return status.code === "signed_out" ? "signed_out" : "failed";
}

/**
 * Whether each cloud backend can be used, from its settings, its credentials and the last check
 * of its driver (`test`). A backend that is off or missing a credential is never asked; the
 * last check's result is kept in memory with its time, so the page shows it without asking the
 * provider again.
 */
export class BackendReadiness {
  private readonly tests = new Map<CloudBackendId, { status: CloudBackendStatus; at: string }>();

  constructor(private readonly deps: { config: HardenSandboxesConfig; now?: () => Date }) {}

  /** Why the backend may not be asked at all (off, or a credential missing); null if it may. */
  async gate(backend: CloudExecutionBackend): Promise<CloudBackendStatus | null> {
    const { driver } = backend;
    const base = { backend: driver.id, available: false, version: null };
    if (!this.deps.config.settings(driver).enabled) {
      return {
        ...base,
        code: "turned_off",
        reason: `${driver.label} is turned off`,
        fix: `Turn it on in ${ON_THE_PAGE}`,
      };
    }
    const missing = await this.deps.config.missing(driver);
    if (missing.length > 0) {
      const names = missing.map((field) => field.label).join(" and ");
      return {
        ...base,
        code: "not_configured",
        reason: `${driver.label} isn't set up: ${names} ${missing.length === 1 ? "isn't" : "aren't"} set`,
        fix: `Set ${missing.length === 1 ? "it" : "them"} in ${ON_THE_PAGE}`,
      };
    }
    return null;
  }

  /** Ask the driver now (unless it is off or not set up) and keep the answer. */
  async check(backend: CloudExecutionBackend): Promise<CloudBackendStatus> {
    const gated = await this.gate(backend);
    if (gated) return gated;
    const status = await backend.cloudStatus().catch(
      (error: unknown): CloudBackendStatus => ({
        backend: backend.id,
        available: false,
        code: "detect_failed",
        version: null,
        reason: `${backend.driver.label} could not be checked: ${errorMessage(error)}`,
        fix: null,
      }),
    );
    const at = (this.deps.now?.() ?? new Date()).toISOString();
    this.tests.set(backend.id, { status, at });
    return status;
  }

  /**
   * The backend's state for the page. `test: "now"` asks the driver again; `"if-untested"`
   * asks only when it wasn't asked since the server started or its settings last changed, so
   * a backend that is on and set up always shows the result of a check.
   */
  async view(
    backend: CloudExecutionBackend,
    test: "now" | "if-untested",
  ): Promise<HardenSandboxBackendStatus> {
    const gated = await this.gate(backend);
    if (gated) {
      return { backend: backend.id, state: stateOf(gated), status: gated, testedAt: null };
    }
    const kept = test === "now" ? undefined : this.tests.get(backend.id);
    const status = kept?.status ?? (await this.check(backend));
    const testedAt = kept?.at ?? this.tests.get(backend.id)?.at ?? null;
    // The account's plan, where it matters: read at that check, or stated on the card.
    const plan = backend.driver.plan?.() ?? null;
    return { backend: backend.id, state: stateOf(status), status, testedAt, plan };
  }

  /** Forget the last check, after its settings or credentials changed. */
  forget(id: CloudBackendId): void {
    this.tests.delete(id);
  }
}
