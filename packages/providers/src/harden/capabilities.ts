import type { ProviderCapabilities } from "@codeden/contracts";

/**
 * CodeHarden's provider capabilities (`packages/contracts/src/harden-provider-capabilities.ts`),
 * declared as a field on the adapter class (one line in the adapter) and merged into what the
 * runner reports (`providerInfo`), so the adapter's own capability object, which upstream's
 * recorded fixtures pin, stays as it is.
 */
export interface HardenAdapterCapabilities {
  /** Every tool call is put to the approval classifier first, at every permission level. */
  readonly hardenClassifiesEveryCall?: boolean;
}

/** The fork's capabilities `adapter` declares; nothing for one that declares none. */
export function hardenCapabilities(adapter: object): Partial<ProviderCapabilities> {
  const declared = adapter as HardenAdapterCapabilities;
  return declared.hardenClassifiesEveryCall === true ? { hardenClassifiesEveryCall: true } : {};
}
