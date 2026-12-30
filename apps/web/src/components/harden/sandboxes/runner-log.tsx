import type { CloudBackendId, HardenLiveSandbox } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";

/**
 * A running cloud sandbox's runner log on the Sandboxes page (phase C8): its runner's own
 * output, read through its backend when someone opens it (never polled, never kept), with
 * secrets redacted by the server and bounded to its newest lines. A stopped sandbox isn't woken.
 */
export function RunnerLogPanel({
  sandbox,
  onClose,
}: {
  sandbox: HardenLiveSandbox;
  onClose: () => void;
}) {
  const client = useClient();
  const log = useQuery({
    queryKey: ["harden-sandboxes", "runner-log", sandbox.backend, sandbox.name],
    queryFn: () =>
      client.hardenSandboxes.runnerLog(sandbox.backend as CloudBackendId, sandbox.name),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return (
    <div
      className="mt-2 w-full rounded-md border border-border bg-muted/40"
      data-testid="runner-log"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5 text-2xs">
        <span className="font-medium">Runner log · {sandbox.name}</span>
        <span className="flex items-center gap-1.5">
          {log.data && (
            <span className="text-muted-foreground" data-testid="runner-log-meta">
              {log.data.lines.length} line{log.data.lines.length === 1 ? "" : "s"}
              {log.data.truncated ? " (newest only)" : ""}
              {log.data.redacted > 0
                ? ` · ${log.data.redacted} secret${log.data.redacted === 1 ? "" : "s"} hidden`
                : ""}
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void log.refetch()}
            disabled={log.isFetching}
          >
            {log.isFetching ? "Reading…" : "Read again"}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} data-testid="runner-log-close">
            Close
          </Button>
        </span>
      </div>
      {log.error ? (
        <p className="px-3 py-2 text-2xs text-status-waiting" data-testid="runner-log-error">
          {log.error.message}
        </p>
      ) : (
        <pre
          className="max-h-72 overflow-auto px-3 py-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap"
          data-testid="runner-log-lines"
        >
          {log.data ? log.data.lines.join("\n") || "(no output yet)" : "Reading…"}
        </pre>
      )}
    </div>
  );
}
