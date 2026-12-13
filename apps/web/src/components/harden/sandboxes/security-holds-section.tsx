import {
  HARDEN_SECURITY_HOLD_TEXT,
  type HardenRefChange,
  type HardenSecurityHold,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { sandboxesKey } from "./use-sandboxes";

export const securityHoldsKey = [...sandboxesKey, "security-holds"] as const;

const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "none");

function changeText(c: HardenRefChange): string {
  if (c.before === null) return `${c.ref} created at ${short(c.after)}`;
  if (c.after === null) return `${c.ref} deleted (was ${short(c.before)})`;
  return `${c.ref} moved from ${short(c.before)} to ${short(c.after)}`;
}

function findingText(hold: HardenSecurityHold): string {
  const when = hold.check === "late" ? "a few minutes after the push" : "around the push";
  if (hold.reason === "refs_unreadable") {
    return `The refs of ${hold.repo} couldn't be read ${when}, so the check couldn't be completed${hold.detail ? ` (${hold.detail})` : ""}.`;
  }
  return `Refs of ${hold.repo} the app's own pushes don't explain changed ${when}.`;
}

/**
 * Security holds (the fixes' review, F1): sessions the ref watch held after a push from their
 * sandbox. Shown only when there is one, or the holds file or the ref watch's record can't be
 * read (N1). Each names the refs and
 * what was stopped; only this computer lifts a hold (another device sees it).
 */
export function SecurityHoldsSection() {
  const client = useClient();
  const queryClient = useQueryClient();
  const holds = useQuery({
    queryKey: securityHoldsKey,
    queryFn: () => client.hardenSandboxes.securityHolds(),
    refetchInterval: 15_000,
  });
  const done = (message: string) => () => {
    void queryClient.invalidateQueries({ queryKey: securityHoldsKey });
    toast.success(message);
  };
  const lift = useMutation({
    mutationFn: (sessionId: string) => client.hardenSandboxes.liftSecurityHold(sessionId),
    onSuccess: done("The hold is lifted"),
    onError: (e) => toast.error("Not lifted", { description: e.message }),
  });
  const repair = useMutation({
    mutationFn: () => client.hardenSandboxes.repairSecurityHolds(),
    onSuccess: done("The security holds file is repaired"),
    onError: (e) => toast.error("Not repaired", { description: e.message }),
  });
  const data = holds.data;
  const refsUnreadable = data?.refWatchUnreadable === true;
  if (!data || (data.holds.length === 0 && !data.unreadable && !refsUnreadable)) return null;
  return (
    <div data-testid="sandbox-security-holds">
      <SettingsSection
        title="Security holds"
        description={`${HARDEN_SECURITY_HOLD_TEXT.held} ${HARDEN_SECURITY_HOLD_TEXT.detection}`}
      >
        {(data.unreadable || refsUnreadable) && (
          <div
            className="flex flex-wrap items-center gap-3 px-4 py-2 text-2xs text-status-waiting"
            data-testid="sandbox-security-holds-unreadable"
            data-refs={refsUnreadable ? "unreadable" : undefined}
          >
            <p className="min-w-0 flex-1 basis-72">
              {data.unreadable
                ? `${HARDEN_SECURITY_HOLD_TEXT.unreadable} Repairing reads it again first: a file that reads now is kept as it is. One that still can't be read is set aside (it isn't deleted) and the holds it held end; holds raised since it couldn't be read are kept.`
                : ""}
              {data.unreadable && refsUnreadable ? " " : ""}
              {refsUnreadable
                ? `${HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable} Repairing sets it aside (it isn't deleted) and drops the checks it owed.`
                : ""}{" "}
              Check the sessions' repositories on GitHub first.
            </p>
            {data.remote ? (
              <span>Only the computer running the app can repair it.</span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={repair.isPending}
                onClick={() => repair.mutate()}
                data-testid="sandbox-security-holds-repair"
              >
                Repair the file
              </Button>
            )}
          </div>
        )}
        {data.holds.map((hold) => (
          <div
            key={hold.sessionId}
            className="flex flex-wrap items-start gap-3 border-t px-4 py-3 text-xs first:border-t-0"
            data-testid="sandbox-security-hold"
            data-session={hold.sessionId}
          >
            <div className="min-w-0 flex-1 basis-72 space-y-1">
              <p className="font-medium">
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: hold.sessionId }}
                  className="underline-offset-2 hover:underline"
                >
                  Session {hold.sessionId.slice(0, 8)}
                </Link>{" "}
                <span className="text-muted-foreground">
                  held {new Date(hold.raisedAt).toLocaleString()}
                </span>
              </p>
              <p>{findingText(hold)}</p>
              {hold.changes.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4 font-mono text-2xs">
                  {hold.changes.map((c) => (
                    <li key={c.ref}>{changeText(c)}</li>
                  ))}
                  {hold.moreChanges > 0 && <li>and {hold.moreChanges} more</li>}
                </ul>
              )}
              <p className="text-muted-foreground">
                {hold.stopped.length > 0
                  ? `Stopped: ${hold.stopped.join("; ")}.`
                  : "Nothing was running for it."}{" "}
                If you or someone else pushed these, it is a false alarm; otherwise check them on
                GitHub before lifting the hold.
              </p>
            </div>
            {data.remote ? (
              <span
                className="text-2xs text-muted-foreground"
                data-testid="sandbox-security-hold-remote"
              >
                Only the computer running the app can lift it.
              </span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={lift.isPending || data.unreadable}
                title={
                  refsUnreadable
                    ? "Lifting this hold leaves the session held until the record of ref checks is repaired"
                    : undefined
                }
                onClick={() => lift.mutate(hold.sessionId)}
                data-testid="sandbox-security-hold-lift"
              >
                Lift the hold
              </Button>
            )}
          </div>
        ))}
      </SettingsSection>
    </div>
  );
}
