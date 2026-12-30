/** What a native browser view may show (§17 Phase 2): the rule the runner's engine follows too. */
export { isAllowedBrowserUrl } from "@codeden/contracts";

/** Links a page may hand to the OS instead (a `mailto:` in a page opens the mail app). */
export function isExternalOnlyUrl(raw: string): boolean {
  try {
    return ["mailto:", "tel:"].includes(new URL(raw).protocol);
  } catch {
    return false;
  }
}
