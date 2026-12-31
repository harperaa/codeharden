import type {
  VerificationAcceptRequest,
  VerificationEscapeDecision,
  VerificationEscapeRequest,
  VerificationPageDays,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useClient } from "@/lib/api";

/** The Verification page's queries and actions (`docs/codeharden-verification-page.md`). */

export const verificationKey = ["harden-verification-page"] as const;

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useVerificationPage(days: VerificationPageDays) {
  const client = useClient();
  return useQuery({
    queryKey: [...verificationKey, days],
    queryFn: () => client.dashboard.verificationPage(days),
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useVerificationPrRuns(projectId: string, prNumber: number | null) {
  const client = useClient();
  return useQuery({
    queryKey: [...verificationKey, "runs", projectId, prNumber],
    queryFn: () => client.dashboard.verificationPrRuns(projectId, prNumber as number),
    enabled: prNumber !== null,
    retry: false,
  });
}

/** Every check on a pull request's head; asked again every minute while it is open. */
export function useVerificationPrChecks(projectId: string, prNumber: number) {
  const client = useClient();
  return useQuery({
    queryKey: [...verificationKey, "checks", projectId, prNumber],
    queryFn: () => client.dashboard.verificationPrChecks(projectId, prNumber),
    refetchInterval: 60_000,
    retry: false,
  });
}

/** Accept, record an escape, or verify now; each refreshes the page when it settles. */
export function useVerificationActions() {
  const client = useClient();
  const queryClient = useQueryClient();
  const settled = () => void queryClient.invalidateQueries({ queryKey: verificationKey });
  const accept = useMutation({
    mutationFn: (req: VerificationAcceptRequest) => client.dashboard.verificationAccept(req),
    onSuccess: (o) => toast.success(`Accepted #${o.prNumber} at ${o.headSha.slice(0, 7)}.`),
    onError: (error) => toast.error("Not accepted", { description: reason(error) }),
    onSettled: settled,
  });
  const allowSize = useMutation({
    mutationFn: (req: { projectId: string; prNumber: number; reason: string }) =>
      client.dashboard.verificationAllowSize(req.projectId, req.prNumber, req.reason),
    onSuccess: (res) => toast.success(res.text),
    onError: (error) => toast.error("Size not allowed", { description: reason(error) }),
    onSettled: settled,
  });
  const recordEscape = useMutation({
    mutationFn: (req: VerificationEscapeRequest) => client.dashboard.verificationEscape(req),
    onSuccess: (e) => toast.success(`Escape recorded against #${e.prNumber}.`),
    onError: (error) => toast.error("Escape not recorded", { description: reason(error) }),
    onSettled: settled,
  });
  const verify = useMutation({
    mutationFn: (pr: { projectId: string; prNumber: number }) =>
      client.dashboard.verificationVerify(pr.projectId, pr.prNumber),
    onSuccess: (res) =>
      res.kind === "started" || res.kind === "joined"
        ? toast.success(res.text)
        : toast.message(res.text),
    onError: (error) => toast.error("Not verified", { description: reason(error) }),
    onSettled: settled,
  });
  const decideEscape = useMutation({
    mutationFn: (req: { id: string; decision: VerificationEscapeDecision }) =>
      client.dashboard.verificationDecideEscape(req.id, req.decision),
    onSuccess: (e) =>
      toast.success(
        e.state === "confirmed"
          ? `Escape confirmed against #${e.prNumber}.`
          : `Candidate against #${e.prNumber} dismissed.`,
      ),
    onError: (error) => toast.error("Not decided", { description: reason(error) }),
    onSettled: settled,
  });
  const confirmTools = useMutation({
    mutationFn: (req: { projectId: string; names: string[] }) =>
      client.dashboard.verificationConfirmTools(req.projectId, req.names),
    onSuccess: () => toast.success("Outside review tools confirmed."),
    onError: (error) => toast.error("Tools not confirmed", { description: reason(error) }),
    onSettled: settled,
  });
  const confirmFinding = useMutation({
    mutationFn: (id: string) => client.dashboard.verificationConfirmFinding(id),
    onSuccess: () => toast.success("Finding confirmed as addressed."),
    onError: (error) => toast.error("Not confirmed", { description: reason(error) }),
    onSettled: settled,
  });
  return { accept, allowSize, recordEscape, verify, decideEscape, confirmTools, confirmFinding };
}

/** The tools confirmed and seen for the Confirm tools list; read only while it is open. */
export function useOutsideTools(projectId: string, open: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: [...verificationKey, "tools", projectId],
    queryFn: () => client.dashboard.verificationOutsideTools(projectId),
    enabled: open,
    retry: false,
  });
}

/** A rate as a whole percentage; "–" when there is no data. */
export const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

/** A duration in the largest whole units ("41m", "2h10m", "40s"); "–" when unknown. */
export function dur(ms: number | null): string {
  if (ms === null) return "–";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h${String(m).padStart(2, "0")}m` : `${h}h`;
}

export const usd = (v: number | null) => (v === null ? "–" : `$${v.toFixed(2)}`);

/** `snake_case` names as words ("test_failure" → "test failure"). */
export const words = (name: string) => name.replaceAll("_", " ");
