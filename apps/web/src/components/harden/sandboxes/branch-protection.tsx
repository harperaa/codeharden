import {
  HARDEN_PROTECTION_UNKNOWN,
  HARDEN_SIGNATURES_WARNING,
  HARDEN_UNPROTECTED_WARNING,
  type HardenRepoProtection,
  hardenOtherRefsLine,
} from "@codeden/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * The default branch's protection where sandboxes are chosen (`docs/codeharden-cloud-sandboxes.md`
 * §9.5, phase C6): a default branch without protection, and a ruleset that requires signed
 * commits (which commits made in a sandbox don't have). Branch protection is the real boundary:
 * the app's own push rule sits beside the agent in the sandbox. A line says whether rulesets keep
 * the other branches and the tags too (final review, I-A): while a push runs, the token at the
 * proxy works for any ref of the repository.
 */

/** The project page's line on sign-in in a Docker container (C6 lifts upstream's limit). */
export const HARDEN_DOCKER_SIGN_IN_NOTE =
  "Providers that need a sign-in use the one stored for sandboxes in Settings › Sandboxes.";

/** What to warn about for a read of the default branch; empty when nothing. */
export function protectionWarnings(protection: HardenRepoProtection | null | undefined): string[] {
  if (!protection) return [];
  const out: string[] = [];
  if (protection.protected === false) out.push(HARDEN_UNPROTECTED_WARNING);
  if (protection.protected === null) out.push(HARDEN_PROTECTION_UNKNOWN);
  if (protection.signaturesRequired) out.push(HARDEN_SIGNATURES_WARNING);
  return out;
}

/** The warnings as a block of lines. */
export function ProtectionWarnings({
  protection,
  className,
}: {
  protection: HardenRepoProtection | null | undefined;
  className?: string;
}) {
  const warnings = protectionWarnings(protection);
  if (warnings.length === 0) return null;
  return (
    <div className={cn("space-y-1", className)} data-testid="branch-protection-warnings">
      {warnings.map((line) => (
        <p key={line} className="flex gap-1.5 text-2xs leading-relaxed text-status-waiting">
          <ShieldAlert className="mt-0.5 size-3 shrink-0" />
          {line}
        </p>
      ))}
    </div>
  );
}

const protectionKey = (projectId: string) => ["harden-sandboxes", "protection", projectId] as const;

/**
 * A GitHub project's default branch protection, read once per project by the server (a GET with
 * your GitHub sign-in), with "Check again". Nothing for a project that isn't on GitHub or a
 * server without the fork's sandboxes.
 */
export function ProjectProtection({ projectId }: { projectId: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: protectionKey(projectId),
    queryFn: () => client.hardenSandboxes.protection(projectId),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const protection = query.data;
  if (!protection) return null;
  const warnings = protectionWarnings(protection);
  const refresh = async () => {
    const next = await client.hardenSandboxes.protection(projectId, true);
    queryClient.setQueryData(protectionKey(projectId), next);
  };
  return (
    <div data-testid="project-protection" className="text-2xs">
      {warnings.length > 0 ? (
        <ProtectionWarnings protection={protection} />
      ) : (
        <p className="text-muted-foreground">
          {protection.defaultBranch} is protected on GitHub
          {protection.signaturesRequired === false ? "; signed commits aren't required" : ""}.
        </p>
      )}
      {protection.error === null && (
        <p className="mt-0.5 text-muted-foreground" data-testid="project-protection-other-refs">
          {hardenOtherRefsLine(protection.otherRefs ?? null)}
        </p>
      )}
      <button
        type="button"
        className="mt-0.5 text-primary underline-offset-2 hover:underline"
        onClick={() => void refresh()}
      >
        Check again
      </button>
    </div>
  );
}
