import type { ProdPreviewState } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { useSnapshot } from "@/lib/queries";
import { homeLabel } from "./control";
import { prodPreviewKey, prodPreviewListKey } from "./use-prod-preview";

/**
 * The Dev Servers page's prod previews (`docs/codeharden-prod-preview.md`): each with its
 * session, status, port and home, and Stop, which stops it and deletes its home (the strip's
 * own default). Like the rest of the page it only watches and stops; nothing here starts one.
 */
export function ProdPreviewsSection() {
  const client = useClient();
  const queryClient = useQueryClient();
  const { data: snapshot } = useSnapshot();
  const list = useQuery({
    queryKey: prodPreviewListKey,
    queryFn: () => client.prodPreview.list(),
    refetchInterval: 5_000,
    retry: false,
  });
  const stop = useMutation({
    mutationFn: (sessionId: string) => client.prodPreview.stop(sessionId, true),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: prodPreviewKey }),
    onError: (error: Error) =>
      toast.error("Prod preview not stopped", { description: error.message }),
  });
  const previews = list.data?.previews ?? [];
  if (previews.length === 0) return null;
  const title = (p: ProdPreviewState) => {
    const session = snapshot?.sessions.find((s) => s.id === p.sessionId);
    return session?.title ?? session?.purpose ?? "Session";
  };
  return (
    <section className="space-y-2" data-testid="prod-previews-section">
      <h2 className="text-xs font-medium text-muted-foreground">
        Prod previews ({previews.length} of at most {list.data?.max ?? 2})
      </h2>
      <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-card">
        {previews.map((p) => (
          <li
            key={p.sessionId}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-xs"
            data-testid="prod-preview-row"
          >
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: p.sessionId }}
              className="min-w-0 truncate font-medium underline-offset-2 hover:underline"
            >
              {title(p)}
            </Link>
            <span className="text-muted-foreground" data-status={p.status}>
              {p.status}
            </span>
            {p.port && <span className="font-mono text-muted-foreground">port {p.port}</span>}
            {homeLabel(p) && <span className="text-muted-foreground">{homeLabel(p)}</span>}
            {p.message && (
              <span className="min-w-0 truncate text-muted-foreground">{p.message}</span>
            )}
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto"
              disabled={stop.isPending || p.status === "stopping"}
              onClick={() => stop.mutate(p.sessionId)}
              data-testid="prod-preview-row-stop"
            >
              <Square />
              Stop
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
