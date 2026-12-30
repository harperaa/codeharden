import { createContext, useContext } from "react";

/**
 * Whether what is rendered is a page in the Den's window (§13.1) rather than the full app around
 * it: the page itself is the same, and everything the shell adds to it stays away.
 */
export const PageWindow = createContext(false);
export const useInPageWindow = (): boolean => useContext(PageWindow);
