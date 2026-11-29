import type { HardenLiveSandbox, HardenLiveSandboxes } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";
import { DeleteSandboxDialog } from "./delete-dialog";
import { LiveStats, usageText } from "./live-stats";
import { RunnerLogPanel } from "./runner-log";
import { age, liveSandboxesKey, timeLeft, useLiveSandboxes } from "./use-sandboxes";

const STATES: Record<HardenLiveSandbox["state"], string> = {
  creating: "Starting",
  running: "Running",
  stopping: "Stopping",
  stopped: "Stopped",
  failed: "Failed",
  gone: "Gone",
  unknown: "Unknown",
};

/**
 * Every sandbox of this install, on Docker and each cloud backend (design §7): its session,
 * state, age, time left in its run and cost so far, with Open (its session), Stop (keeps its
 * disk) and Delete… (by the archive rule). A sandbox no live session uses is marked as an
 * orphan. Another device can stop and delete them too.
 */
export function LiveSandboxesSection() {
  const live = useLiveSandboxes();
  const [deleting, setDeleting] = useState<HardenLiveSandbox | null>(null);
  const data = live.data;
  return (
    <div data-testid="sandbox-live">
      <SettingsSection
        title="Live sandboxes"
        description="Stop keeps a sandbox's disk; Delete removes it, and asks first if its clone holds work that isn't pushed."
      >
        {!data ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">Loading…</p>
        ) : data.sandboxes.length === 0 ? (
          <p className="px-4 py-3 text-xs text-muted-foreground" data-testid="sandbox-live-empty">
            No sandboxes. A session in a project that runs on Docker or a cloud backend gets one of
            its own.
          </p>
        ) : (
          data.sandboxes.map((sandbox) => (
            <SandboxRow
              key={`${sandbox.backend}:${sandbox.name}`}
              sandbox={sandbox}
              onDelete={() => setDeleting(sandbox)}
            />
          ))
        )}
        {data?.problems.map((p) => (
          <p
            key={p.backendLabel}
            className="px-4 py-2 text-2xs text-status-waiting"
            data-testid="sandbox-live-problem"
          >
            {p.backendLabel}: {p.message}
          </p>
        ))}
        {data?.unreadableBooks?.map((b) => (
          <p
            key={b.backendLabel}
            className="px-4 py-2 text-2xs text-status-waiting"
            data-testid="sandbox-live-unreadable-book"
          >
            {b.backendLabel}: the list of sandboxes this install made couldn't be read (
            {new Date(b.since).toLocaleString()}). Every sandbox there that carries this install's
            label is treated as its own: counted, stopped when no session uses it, never deleted
            without asking, until each is known again.
          </p>
        ))}
      </SettingsSection>
      {deleting && <DeleteSandboxDialog sandbox={deleting} onClose={() => setDeleting(null)} />}
    </div>
  );
}

function SandboxRow({ sandbox, onDelete }: { sandbox: HardenLiveSandbox; onDelete: () => void }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [confirmStop, setConfirmStop] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const stop = useMutation({
    mutationFn: () => client.hardenSandboxes.stop(sandbox.backend, sandbox.name),
    onSuccess: (list: HardenLiveSandboxes) => {
      queryClient.setQueryData(liveSandboxesKey, list);
      setConfirmStop(false);
      toast.success("Sandbox stopped; its disk is kept");
    },
    onError: (e) => toast.error("Sandbox not stopped", { description: e.message }),
  });
  const stoppable = sandbox.state === "running" || sandbox.state === "creating";
  const cost =
    sandbox.costUsd === null
      ? "—"
      : `${sandbox.costSource === "estimated" ? "≈ " : ""}$${sandbox.costUsd.toFixed(2)}`;
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
      data-testid="sandbox-row"
      data-name={sandbox.name}
    >
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">
          <span className="truncate" data-testid="sandbox-row-session">
            {sandbox.sessionTitle ?? (sandbox.sessionId ? "Untitled session" : "No session")}
          </span>
          {sandbox.orphan && (
            <span
              className="rounded bg-status-waiting/15 px-1.5 py-0.5 text-2xs font-medium text-status-waiting"
              data-testid="sandbox-row-orphan"
            >
              Orphan
            </span>
          )}
          {sandbox.busy && (
            <span
              className="text-2xs font-normal text-status-running"
              data-testid="sandbox-row-busy"
            >
              working
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate text-2xs text-muted-foreground">
          {sandbox.backendLabel}
          {sandbox.projectName ? ` · ${sandbox.projectName}` : ""} · {sandbox.name}
        </div>
        {sandbox.mustStop ? (
          <div className="mt-0.5 text-2xs text-status-failed" data-testid="sandbox-row-must-stop">
            Must stop: {sandbox.mustStop.reason}. Its stop isn't confirmed yet (tried{" "}
            {sandbox.mustStop.attempts} time{sandbox.mustStop.attempts === 1 ? "" : "s"}; tried
            again every minute). Until it is, nothing is linked to it, woken or sent through it.
          </div>
        ) : (
          sandbox.stoppedBecause && (
            <div
              className="mt-0.5 text-2xs text-muted-foreground"
              data-testid="sandbox-row-stopped"
            >
              {sandbox.stoppedBecause}; the next message wakes it
            </div>
          )
        )}
        {sandbox.suspect && (
          <div className="mt-0.5 text-2xs text-status-waiting" data-testid="sandbox-row-suspect">
            Known by its label only: the list of sandboxes this install made couldn't be read.
          </div>
        )}
        <LiveStats sandbox={sandbox} />
      </div>
      <dl className="grid w-full grid-cols-5 gap-x-4 text-2xs sm:w-[26rem]">
        <Figure label="State" value={STATES[sandbox.state]} testId="sandbox-row-state" />
        <Figure label="Age" value={age(sandbox.createdAt)} />
        <Figure label="Run left" value={timeLeft(sandbox.runExpiresAt)} />
        <Figure label="Usage" value={usageText(sandbox)} testId="sandbox-row-usage" />
        <Figure
          label={sandbox.costSource === "estimated" ? "Cost (est.)" : "Cost"}
          value={cost}
          testId="sandbox-row-cost"
        />
      </dl>
      <div className="ml-auto flex items-center gap-1.5">
        {sandbox.runnerLog && (
          <Button
            size="sm"
            variant="ghost"
            disabled={sandbox.state !== "running"}
            title={sandbox.state === "running" ? "Its runner's own output" : "Only while it runs"}
            onClick={() => setShowLog((v) => !v)}
            data-testid="sandbox-log"
          >
            Log
          </Button>
        )}
        {sandbox.sessionId ? (
          <Button size="sm" variant="ghost" asChild>
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: sandbox.sessionId }}
              data-testid="sandbox-open"
            >
              Open
            </Link>
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled data-testid="sandbox-open">
            Open
          </Button>
        )}
        {confirmStop ? (
          <Button
            size="sm"
            variant="outline"
            className="text-status-failed"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
            data-testid="sandbox-stop-confirm"
          >
            Stop the running turn?
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={!stoppable || stop.isPending}
            onClick={() => (sandbox.busy ? setConfirmStop(true) : stop.mutate())}
            data-testid="sandbox-stop"
          >
            Stop
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className={cn("text-status-failed")}
          onClick={onDelete}
          data-testid="sandbox-delete"
        >
          Delete…
        </Button>
      </div>
      {showLog && <RunnerLogPanel sandbox={sandbox} onClose={() => setShowLog(false)} />}
    </div>
  );
}

function Figure({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}
