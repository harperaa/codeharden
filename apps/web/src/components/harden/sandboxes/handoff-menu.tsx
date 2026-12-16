import type { HardenHandoffOptions, HardenHandoffTarget, Session } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Lock } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useClient } from "@/lib/api";

export const handoffKey = (sessionId: string) => ["harden", "handoff", sessionId] as const;

/** Where a running session could continue, and its handoff links (C10). */
export function useHandoffOptions(session: Pick<Session, "id" | "role">, fast = false) {
  const client = useClient();
  return useQuery({
    queryKey: handoffKey(session.id),
    queryFn: () => client.hardenSandboxes.handoffOptions(session.id),
    enabled: session.role === "agent",
    staleTime: 15_000,
    // While its dialog waits on a running turn, it asks again often.
    refetchInterval: fast ? 2_000 : 60_000,
    retry: false,
  });
}

/**
 * "Continue this session on …" in the running session's picker (§8.3 option B), beside "Where new
 * sessions start": every other place, each disabled with the server's reason when it can't be
 * used now. A reason that holds for every place (a project not on GitHub, say) is said once.
 */
export function HandoffItems({
  options,
  onPick,
}: {
  options: HardenHandoffOptions | undefined;
  onPick: (target: HardenHandoffTarget) => void;
}) {
  if (!options || options.continuedAs) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-2xs">Continue this session on …</DropdownMenuLabel>
      {options.blocked ? (
        <p className="px-2 pb-1.5 text-2xs text-muted-foreground" data-testid="handoff-blocked">
          {options.blocked}
        </p>
      ) : (
        options.targets.map((target) => (
          <DropdownMenuItem
            key={target.backend}
            disabled={!target.available}
            onSelect={() => onPick(target)}
            className="items-start py-1.5"
            data-testid={`handoff-target-${target.backend}`}
          >
            <ArrowRight className="mt-0.5 size-4" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px]">Continue on {target.label}</span>
              {target.reason && (
                <span className="block text-2xs text-muted-foreground">{target.reason}</span>
              )}
            </span>
          </DropdownMenuItem>
        ))
      )}
    </>
  );
}

/** A handed-over session is read-only: a link to where it continues. */
export function HandoffReadOnly({ options }: { options: HardenHandoffOptions | undefined }) {
  const link = options?.continuedAs;
  if (!link) return null;
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: link.sessionId }}
      className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border px-2 py-0.5 text-2xs text-muted-foreground hover:text-foreground"
      title={`This session continues on ${link.label}; it is read-only here.`}
      data-testid="handoff-read-only"
    >
      <Lock className="size-3 shrink-0" />
      <span className="truncate">
        Read-only · continues on {link.label}
        {link.title ? `: ${link.title}` : ""}
      </span>
      <ArrowRight className="size-3 shrink-0" />
    </Link>
  );
}
