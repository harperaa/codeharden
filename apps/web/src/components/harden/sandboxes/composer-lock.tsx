import {
  HARDEN_HANDOFF_TEXT,
  HARDEN_SECURITY_HOLD_TEXT,
  type HardenHandoffOptions,
  type HardenSecurityHolds,
  isCloudBackendId,
  type Session,
} from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Lock, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useClient } from "@/lib/api";
import { useHandoffOptions } from "./handoff-menu";
import { securityHoldsKey } from "./security-holds-section";

/** Why a session's composer takes nothing now, and where its work continues; null when it does. */
export function composerLock(
  session: Pick<Session, "id" | "archivedAt">,
  handoff: HardenHandoffOptions | undefined,
  holds: HardenSecurityHolds | undefined,
): { reason: string; held: boolean; link: HardenHandoffOptions["continuedAs"] } | null {
  if (holds?.holds.some((h) => h.sessionId === session.id)) {
    return { reason: HARDEN_SECURITY_HOLD_TEXT.held, held: true, link: null };
  }
  if (handoff?.continuedAs) {
    return { reason: HARDEN_HANDOFF_TEXT.readOnly, held: false, link: handoff.continuedAs };
  }
  if (handoff?.inFlight)
    return { reason: HARDEN_HANDOFF_TEXT.handingOver, held: false, link: null };
  // Where it runs now: a sandbox (the server holds every one while a holds record can't be read),
  // and a cloud sandbox (kept, stopped and never woken while its session is archived).
  const backend = handoff?.from?.backend;
  if (backend && backend !== "local") {
    if (holds?.unreadable) {
      return { reason: HARDEN_SECURITY_HOLD_TEXT.unreadable, held: true, link: null };
    }
    if (holds?.refWatchUnreadable) {
      return { reason: HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable, held: true, link: null };
    }
  }
  if (backend && isCloudBackendId(backend) && session.archivedAt) {
    return { reason: HARDEN_HANDOFF_TEXT.archivedKept, held: false, link: null };
  }
  return null;
}

/**
 * The session's composer, disabled with the reason when the server would refuse what it sends
 * (the second verification, N12): a session that continues elsewhere (with the link to where),
 * one being handed over, one a security notice holds, a sandbox's session while a holds record
 * can't be read, and an archived session whose cloud sandbox is kept (the third verification's
 * nit). The server's own refusal stays; this only stops typing into a composer that can't send.
 */
export function HardenComposerLock({
  session,
  children,
}: {
  session: Pick<Session, "id" | "role" | "archivedAt">;
  children: ReactNode;
}) {
  const client = useClient();
  const handoff = useHandoffOptions(session).data;
  const holds = useQuery({
    queryKey: securityHoldsKey,
    queryFn: () => client.hardenSandboxes.securityHolds(),
    refetchInterval: 15_000,
    retry: false,
  }).data;
  const lock = composerLock(session, handoff, holds);
  if (!lock) return <>{children}</>;
  const Icon = lock.held ? ShieldAlert : Lock;
  return (
    <div data-testid="harden-composer-lock" data-held={lock.held ? "held" : undefined}>
      <div className="mx-auto w-full max-w-[46rem] px-3 sm:px-6">
        <div
          role="status"
          className="mb-2 flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          <Icon className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {lock.reason}
            {lock.link && (
              <>
                {" "}
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: lock.link.sessionId }}
                  className="inline-flex items-center gap-0.5 font-medium text-foreground underline-offset-2 hover:underline"
                  data-testid="harden-composer-lock-link"
                >
                  Continue on {lock.link.label}
                  {lock.link.title ? `: ${lock.link.title}` : ""}
                  <ArrowRight className="size-3" />
                </Link>
              </>
            )}
          </span>
        </div>
      </div>
      {/* A disabled fieldset: nothing in the composer can be typed in, picked or sent. */}
      <fieldset disabled aria-label={lock.reason} className="m-0 min-w-0 border-0 p-0 opacity-60">
        {children}
      </fieldset>
    </div>
  );
}
