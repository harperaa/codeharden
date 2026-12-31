import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChanges,
  type HardenHandoffTarget,
  type Session,
  type StartHardenHandoffInit,
} from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { ApiRequestError } from "@/lib/api/http";
import { defaultTicks, HandoffChangesList, needsOwnTick } from "./handoff-changes";
import { handoffKey, useHandoffOptions } from "./handoff-menu";
import { placementKeys } from "./use-placements";

/** Answers after which the dialog lists the files again: they changed under it. */
const RELIST = new Set(["changes_changed", "uncommitted_changes"]);

/**
 * "Continue on …" (§8.3 option B): what happens, said before anything does. The server checks the
 * target first and refuses before any change; a stopped sandbox is said to be started to read its
 * changes before the person goes on. Every uncommitted path is then listed (`handoff-changes.tsx`)
 * and only the ticked ones go into the `wip:` commit; files that changed since the listing are
 * listed again. A running turn is waited for. From a sandbox to this computer, the dialog says
 * the code and the brief come from an isolated agent. On success the new session opens.
 */
export function HandoffDialog({
  session,
  target,
  onClose,
}: {
  session: Session;
  target: HardenHandoffTarget;
  onClose: () => void;
}) {
  const client = useClient();
  const queries = useQueryClient();
  // The router isn't around in every render of the composer.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  const options = useHandoffOptions(session, true).data;
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState<HardenHandoffChanges | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const running = options?.turnRunning ?? false;
  const branch = options?.branch ?? session.branch ?? "its branch";
  const title = session.title ?? session.purpose;
  const fromSandbox = !!options?.from && options.from.backend !== "local";

  const list = async (before?: ReadonlySet<string>) => {
    const listed = await client.hardenSandboxes.handoffChanges(session.id, target.backend);
    setChanges(listed);
    setTicked(defaultTicks(listed, before));
    return listed;
  };

  const start = async (req: StartHardenHandoffInit) => {
    const done = await client.hardenSandboxes.startHandoff(session.id, req);
    void queries.invalidateQueries({ queryKey: handoffKey(session.id) });
    void queries.invalidateQueries({ queryKey: placementKeys.all });
    toast.success(
      done.status === "started"
        ? `Continues on ${done.to.label}`
        : `Starting on ${done.to.label}; this session turns read-only once it runs`,
    );
    onClose();
    await router?.navigate({
      to: "/sessions/$sessionId",
      params: { sessionId: done.to.sessionId },
    });
  };

  const run = async (step: () => Promise<void>) => {
    setBusy(true);
    setFailed(null);
    try {
      await step();
    } catch (error) {
      if (error instanceof ApiRequestError && RELIST.has(error.code)) {
        setNotice(HARDEN_HANDOFF_TEXT.changesChanged);
        await list(ticked).catch((e: unknown) =>
          setFailed(e instanceof Error ? e.message : String(e)),
        );
      } else {
        setFailed(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusy(false);
    }
  };

  // Continue: list first; with nothing uncommitted, go on at once.
  const go = () =>
    run(async () => {
      const listed = await list();
      if (listed.files.length === 0) {
        await start({ to: target.backend, uncommitted: "refuse", fingerprint: listed.fingerprint });
      }
    });

  const confirm = () =>
    run(async () => {
      if (!changes) return;
      const paths = changes.files.filter((f) => ticked.has(f.path));
      await start({
        to: target.backend,
        uncommitted: "commit",
        fingerprint: changes.fingerprint,
        paths: paths.map((f) => f.path),
        includeCredentials: paths.filter((f) => needsOwnTick(f)).map((f) => f.path),
      });
    });

  const toggle = (path: string, on: boolean) =>
    setTicked((now) => {
      const next = new Set(now);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });

  const count = ticked.size;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="handoff-dialog">
        <DialogHeader>
          <DialogTitle>
            Continue “{title}” on {target.label}?
          </DialogTitle>
          <DialogDescription asChild>
            <ul className="list-disc space-y-1.5 pl-4 text-left">
              <li>
                You see every uncommitted file first and choose which go into a <code>wip:</code>{" "}
                commit; the branch <code className="font-mono">{branch}</code> is pushed, and a new
                session starts on {target.label} from it, with a brief of this one: what was asked,
                what is done, what is open.
              </li>
              <li>{HARDEN_HANDOFF_TEXT.notAMove}</li>
              <li>{HARDEN_HANDOFF_TEXT.lost}</li>
              <li>
                This session then becomes read-only, with a link to the new one. Its sandbox is
                released by the archive rule: one that holds work nowhere else is kept.
              </li>
            </ul>
          </DialogDescription>
        </DialogHeader>
        {fromSandbox && target.backend === "local" && (
          <p className="text-xs text-status-waiting" data-testid="handoff-from-sandbox">
            {HARDEN_HANDOFF_TEXT.fromSandbox}
          </p>
        )}
        {session.autonomy === "unrestricted" && (
          <p className="text-xs text-status-waiting" data-testid="handoff-full-after">
            {HARDEN_HANDOFF_TEXT.fullAfter}
          </p>
        )}
        {options?.from?.stopped && !changes && (
          <p className="text-xs text-muted-foreground" data-testid="handoff-stopped">
            {HARDEN_HANDOFF_TEXT.sandboxStopped}
          </p>
        )}
        {running && (
          <p className="text-xs text-status-waiting" data-testid="handoff-waiting">
            A turn is running. This waits for it to finish (or interrupt it yourself), then you can
            continue.
          </p>
        )}
        {changes && changes.files.length > 0 && (
          <div
            className="rounded-md border border-status-waiting/40 bg-status-waiting/5 p-2"
            data-testid="handoff-uncommitted"
          >
            <p className="mb-1 text-xs" data-testid="handoff-listed-note">
              {notice ?? (changes.woke ? HARDEN_HANDOFF_TEXT.woke : HARDEN_HANDOFF_TEXT.listed)}
            </p>
            <HandoffChangesList
              changes={changes}
              ticked={ticked}
              onToggle={toggle}
              disabled={busy}
            />
          </div>
        )}
        {failed && (
          <p className="text-xs text-status-failed" role="alert" data-testid="handoff-failed">
            {failed}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {changes && changes.files.length > 0 ? (
            <Button disabled={busy} onClick={() => void confirm()} data-testid="handoff-commit">
              {count > 0
                ? `Commit ${count} file(s) as wip: and continue`
                : "Continue, leaving them uncommitted"}
            </Button>
          ) : (
            <Button
              disabled={busy || running}
              onClick={() => void go()}
              data-testid="handoff-confirm"
            >
              {running ? "Waiting for the turn…" : busy ? "Handing over…" : "Continue"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
