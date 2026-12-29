import { useQuery } from "@tanstack/react-query";
import { Check, Circle } from "lucide-react";
import type { ReactNode } from "react";
import { SettingRow } from "@/components/settings/settings-ui";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";
import { signInKey } from "./sign-in-parts";

/**
 * The two sub-panels of a cloud backend's card: "Required to use …", a short checklist of what
 * must be done before a session can run there (each item marked done or not), and "Optional
 * settings", everything with a working default. Layout only: the rows inside are the same.
 */
export function CardPanel({
  title,
  description,
  testId,
  children,
}: {
  title: string;
  description?: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div className="mt-4" data-testid={testId}>
      <h3 className="text-[13px] font-semibold">{title}</h3>
      {description && <p className="mt-0.5 text-2xs text-muted-foreground">{description}</p>}
      <div className="mt-2 divide-y divide-border rounded-xl border border-border bg-card">
        {children}
      </div>
    </div>
  );
}

/** One item of the required checklist: its mark (done or not yet), then its row. */
export function RequiredItem({
  id,
  done,
  children,
}: {
  /** A stable name for the item (tests read the order). */
  id: string;
  done: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="flex items-start"
      data-testid="sandbox-required-item"
      data-item={id}
      data-done={done ? "yes" : "no"}
    >
      <span
        className={cn(
          "mt-4 ml-4 flex size-4 shrink-0 items-center justify-center rounded-full",
          done ? "bg-status-done/15 text-status-done" : "text-muted-foreground",
        )}
        title={done ? "Done" : "Not done yet"}
      >
        {done ? (
          <Check className="size-3" aria-hidden />
        ) : (
          <Circle className="size-3" aria-hidden />
        )}
        <span className="sr-only">{done ? "Done" : "Not done yet"}</span>
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Whether at least one agent has a sign-in stored for sandboxes (the page's sign-in section). */
export function useAgentSignedIn(): boolean | null {
  const client = useClient();
  const query = useQuery({ queryKey: signInKey, queryFn: () => client.hardenSandboxes.signIn() });
  if (!query.data) return null;
  return query.data.providers.some((p) => p.using !== null);
}

/** The required item that points to Provider sign-in for sandboxes, below, without moving it. */
export function SignInPointerRow({ signedIn }: { signedIn: boolean | null }) {
  return (
    <SettingRow
      label="An agent signed in for sandboxes"
      help="Sign in at least one agent for sandboxes: see Provider sign-in for sandboxes below. Your own sign-in on this computer isn't copied; an agent that needs no sign-in runs without one."
    >
      <span className="text-xs text-muted-foreground" data-testid="sandbox-required-sign-in">
        {signedIn === null ? "Checking…" : signedIn ? "At least one" : "None yet"}
      </span>
    </SettingRow>
  );
}
