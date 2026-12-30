import {
  HARDEN_DEFAULT_PUBLIC_LINK_MINUTES,
  HARDEN_PUBLIC_LINK_REASONS,
  type HardenPublicLinkInfo,
  type HardenPublicLinkState,
} from "@codeden/contracts";
import type { HardenSandboxesApi } from "../harden-sandboxes-api";

/** A fake token, shown in the mock's one-time dialog: 43 characters, nothing real. */
export const MOCK_PUBLIC_LINK_TOKEN = "FAKE-mock-token-not-real-0000000000000000000";

/**
 * The mock client's public preview links (C9): sessions in `sandboxed` may get one; a session
 * that has one shows when it was made and Revoke, never the link again.
 */
export function mockPublicLinksApi(
  sandboxed: (sessionId: string) => boolean,
): Pick<
  HardenSandboxesApi,
  "publicLinkState" | "makePublicLink" | "revokePublicLink" | "publicLinks"
> {
  const links = new Map<string, HardenPublicLinkInfo>();
  const state = (sessionId: string): HardenPublicLinkState => {
    const reason = sandboxed(sessionId) ? null : HARDEN_PUBLIC_LINK_REASONS.notSandbox;
    return {
      sessionId,
      available: reason === null,
      reason,
      link: links.get(sessionId) ?? null,
      remote: false,
      maxMinutes: sandboxed(sessionId) ? HARDEN_DEFAULT_PUBLIC_LINK_MINUTES : null,
    };
  };
  return {
    publicLinkState: async (sessionId) => state(sessionId),
    makePublicLink: async (sessionId) => {
      const now = Date.now();
      links.set(sessionId, {
        sessionId,
        projectId: "p-storefront",
        backend: "fake-sandbox",
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + HARDEN_DEFAULT_PUBLIC_LINK_MINUTES * 60_000).toISOString(),
      });
      return {
        url: `https://sb-mock-4317.example.invalid/?t=${MOCK_PUBLIC_LINK_TOKEN}`,
        state: state(sessionId),
      };
    },
    revokePublicLink: async (sessionId) => {
      links.delete(sessionId);
      return state(sessionId);
    },
    publicLinks: async () => ({ links: [...links.values()] }),
  };
}
