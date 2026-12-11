import type {
  VerificationLearningView,
  VerificationLessonAction,
  VerificationProposalAction,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { verificationKey } from "./use-verification";

/** One project's lessons and proposals, and a person's actions on them. */

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useLearning(projectId: string) {
  const client = useClient();
  const key = [...verificationKey, "learning", projectId];
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: key,
    queryFn: () => client.dashboard.verificationLearning(projectId),
    // The server's pass promotes, retires and proposes on its own: read again like the page.
    refetchInterval: 60_000,
    retry: false,
  });
  // A read still in flight would land after an action's answer and show the state before it.
  const settle = async (view: VerificationLearningView) => {
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData(key, view);
  };
  const lesson = useMutation({
    mutationFn: (a: { id: string; action: VerificationLessonAction }) =>
      client.dashboard.verificationLessonAction(projectId, a.id, a.action),
    onSuccess: async (view, a) => {
      await settle(view);
      toast.success(
        a.action === "forget"
          ? "Forgotten in the factory; a copy stays in the record."
          : a.action === "retire"
            ? "Retired: it leaves briefs."
            : view.learnFromReviews
              ? "Restored: it is back in briefs."
              : "Restored. Learn from reviews is off, so no lesson reaches briefs.",
      );
    },
    onError: (error) => toast.error("Not done", { description: reason(error) }),
  });
  const proposal = useMutation({
    mutationFn: (a: { id: string; action: VerificationProposalAction; reason?: string }) =>
      client.dashboard.verificationProposalAction(projectId, a.id, a.action, a.reason),
    onSuccess: async (view, a) => {
      await settle(view);
      const filed = view.proposals.find((p) => p.id === a.id);
      toast.success(a.action === "file" ? `Filed as issue #${filed?.issue ?? "?"}.` : "Dismissed.");
    },
    onError: (error) => toast.error("Not done", { description: reason(error) }),
  });
  return { query, lesson, proposal };
}
