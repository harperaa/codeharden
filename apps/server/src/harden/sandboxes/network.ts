import {
  type CloudBackendSettings,
  type CloudCapabilities,
  type CloudNetworkPolicy,
  HARDEN_RESTRICTED_NETWORK_NOTICE,
  type HardenSandboxProjectSettings,
  restrictedNetwork,
} from "@codeden/contracts";

/**
 * A session's sandbox network (`docs/codeharden-cloud-sandboxes.md` §9.3): the project's switch
 * when it set one, else the backend's; restricted to the base list, the session's own provider's
 * API hosts (`ProviderSignIn.apiHosts`: the sign-in table's, or the saved endpoint's host when
 * OpenCode signs in at its own endpoint; never from the UI) and the hosts a person added. An
 * extra host or endpoint that isn't a plain hostname can't reach here: both are refused when saved.
 */
export function sandboxNetwork(
  settings: Pick<CloudBackendSettings, "network" | "extraHosts">,
  project: Pick<HardenSandboxProjectSettings, "network">,
  providerHosts: readonly string[],
): CloudNetworkPolicy {
  const mode = project.network ?? settings.network;
  if (mode === "open") return { mode: "open" };
  return restrictedNetwork({ providerHosts, extraHosts: settings.extraHosts });
}

/**
 * The line a session's system prompt gets about its sandbox's network: the notice when the
 * backend enforces a restricted policy, nothing when it is open or can't enforce one (Docker).
 */
export function networkNotice(
  capabilities: Pick<CloudCapabilities, "networkPolicy">,
  policy: CloudNetworkPolicy,
): string | null {
  if (capabilities.networkPolicy === "none" || policy.mode === "open") return null;
  return HARDEN_RESTRICTED_NETWORK_NOTICE;
}
