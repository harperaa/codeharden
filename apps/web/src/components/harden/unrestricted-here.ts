import { useAnotherDevice } from "./another-device";

/** What the permission pickers say on another device, in place of the level's own line. */
export const UNRESTRICTED_HERE = "Can only be chosen on the computer running CodeHarden.";

/**
 * Unrestricted is chosen on the computer running CodeHarden, and the server refuses it from a
 * paired device (`apps/server/src/harden/unrestricted-here.ts`). On such a device this returns the
 * line the pickers show with the level switched off; null at the computer itself.
 */
export function useUnrestrictedHere(): string | null {
  return useAnotherDevice() ? UNRESTRICTED_HERE : null;
}
