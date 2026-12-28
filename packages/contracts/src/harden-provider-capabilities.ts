import { z } from "zod";

/**
 * CodeHarden's own provider capabilities, added to `ProviderCapabilities` in one line. The UI
 * and the server read them as they read the others, never by provider id.
 */
export const HARDEN_PROVIDER_CAPABILITIES = {
  /**
   * The app's approval classifier is asked before every tool call the agent makes, at every
   * permission level, including calls the provider would allow by itself (its own allow lists,
   * its own sandbox), so a guard the classifier keeps holds for this provider's agents. A prod
   * preview runs only such providers (`docs/codeharden-prod-preview.md`, "How it stays apart"):
   * its guard on the installed app's home is the classifier. False or absent: some calls run
   * without the classifier being asked (a provider's own sandbox decides them).
   */
  hardenClassifiesEveryCall: z.boolean().optional(),
};
